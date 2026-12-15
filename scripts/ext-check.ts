// End-to-end check of the pi extension without pi or a microphone: the extension is loaded against a
// fake pi and a fake ctx, the audio comes from a generated sample played through ffmpeg, and the STT
// endpoint is a local stub that can be switched to fail.

import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeSample } from "./sample.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function wavsIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((f) => f.endsWith(".wav"));
  } catch {
    return [];
  }
}

async function main(): Promise<void> {
  // (a) the sample and the STT stub.
  const sample = await makeSample();
  const tmp = await mkdtemp(join(tmpdir(), "pi-dictate-ext-"));
  let fail = false;
  let n = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (fail) {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "boom" } }));
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ text: `hello commander ${++n}` }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;

  // (b) configuration through the environment, before the extension is imported.
  const configFile = join(tmp, "config.json");
  await writeFile(
    configFile,
    JSON.stringify({ shortcut: ["ctrl+shift+m", "alt+m"], replacements: { commander: "Kommander", "cube ctl": "kubectl" } }),
  );
  process.env.PI_DICTATE_CONFIG = configFile;
  process.env.PI_DICTATE_HOME = tmp;
  process.env.PI_DICTATE_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.PI_DICTATE_MODEL = "stub";
  process.env.PI_DICTATE_API_KEY_ENV = "PI_DICTATE_CHECK_KEY";
  process.env.PI_DICTATE_CHECK_KEY = "x";
  process.env.PI_DICTATE_MIC = "file:" + sample;
  delete process.env.PI_DICTATE_SHORTCUT;

  // (c) a fake pi that records what the extension registers and refuses to send anything.
  const shortcuts = new Map<string, any>();
  const commands = new Map<string, any>();
  const handlers = new Map<string, any>();
  const pi = {
    registerShortcut: (k: string, o: any) => shortcuts.set(k, o),
    registerCommand: (name: string, o: any) => commands.set(name, o),
    on: (event: string, h: any) => handlers.set(event, h),
    sendUserMessage() {
      throw new Error("must never send");
    },
    sendMessage() {
      throw new Error("must never send");
    },
  };
  const mod = await import("../index.ts");
  mod.default(pi);

  assert.ok(shortcuts.has("ctrl+shift+m"), "the ctrl+shift+m shortcut is registered");
  assert.ok(shortcuts.has("alt+m"), "the alt+m shortcut is registered");
  assert.ok(commands.has("dictate"), "the /dictate command is registered");
  assert.ok(handlers.has("session_shutdown"), "the session_shutdown handler is registered");

  // (d) a fake ctx that only holds an editor string and a cursor.
  const notes: { m: string; t?: string }[] = [];
  const statuses: (string | undefined)[] = [];
  let editor = "before after";
  let cursor = 7;
  const ctx: any = {
    mode: "tui",
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      notify: (m: string, t?: string) => notes.push({ m, t }),
      setStatus: (_k: string, v?: string) => statuses.push(v),
      setWidget: () => {},
      getEditorText: () => editor,
      setEditorText: (t: string) => {
        editor = t;
        cursor = t.length;
      },
      pasteToEditor: (t: string) => {
        editor = editor.slice(0, cursor) + t + editor.slice(cursor);
        cursor += t.length;
      },
      theme: { fg: (_c: string, s: string) => s },
    },
  };
  const dir = join(tmp, "recordings");
  const toggle = () => shortcuts.get("ctrl+shift+m").handler(ctx);
  const dictate = (args: string) => commands.get("dictate").handler(args, ctx);

  // (e) success: record 4 s, stop, the transcript is inserted at the cursor.
  await toggle();
  await sleep(4000);
  assert.ok(
    statuses.some((s) => typeof s === "string" && s.includes("REC")),
    "a REC status is shown while recording",
  );
  await dictate("");
  assert.ok(
    /^before hello Kommander \d+ after$/.test(editor),
    `transcript lands between 'before ' and ' after': ${JSON.stringify(editor)}`,
  );
  assert.ok(editor.includes("hello"), `editor contains the transcript: ${JSON.stringify(editor)}`);
  assert.ok(editor.includes("Kommander"), `editor contains the replacement: ${JSON.stringify(editor)}`);
  assert.ok(!editor.includes("commander"), `editor does not contain the unreplaced word: ${JSON.stringify(editor)}`);
  assert.equal((await wavsIn(dir)).length, 0, "no .wav is left after a successful transcription");

  // (f) failure: the endpoint answers 500, the editor is untouched and one recording is kept.
  const editorBefore = editor;
  fail = true;
  await toggle();
  await sleep(3000);
  await dictate("");
  assert.equal(editor, editorBefore, "the editor is unchanged when transcription fails");
  assert.equal((await wavsIn(dir)).length, 1, "exactly one .wav is kept after a failed transcription");
  assert.ok(
    notes.some((nt) => nt.t === "error" && nt.m.includes("/dictate retry")),
    "an error note points at /dictate retry",
  );

  // (g) retry: the kept recording is transcribed and removed.
  fail = false;
  await dictate("retry");
  assert.ok(editor.length > editorBefore.length, `the editor grew on retry: ${JSON.stringify(editor)}`);
  assert.ok(editor.endsWith(" after"), `the retried transcript still sits before ' after': ${JSON.stringify(editor)}`);
  assert.equal((await wavsIn(dir)).length, 0, "no .wav is left after retry");

  // (h) shutdown is clean.
  await handlers.get("session_shutdown")();
  server.close();
  server.closeAllConnections?.();
  console.log("EXT-CHECK OK");
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack || e.message : e);
  process.exit(1);
});
