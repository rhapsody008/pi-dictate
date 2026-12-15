// End-to-end check of the pi extension without pi or a microphone: the extension is loaded against a
// fake pi and a fake ctx, the audio comes from a generated sample played through ffmpeg, and the STT
// endpoint is a local stub that can be switched to fail.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { mkdtemp, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appleUnavailable } from "../src/apple.ts";
import { makeSample } from "./sample.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The API key used by the check: it must never be printed by the extension. */
const KEY_VALUE = "sk-check-3f9a7c21";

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
  let hits = 0;
  /** Pieces the stub answers 500 to, numbered by first-seen request body size (a retry has the same size). */
  const failPieces = new Set<number>();
  let sizeNumbers = new Map<number, number>();
  const server = createServer((req, res) => {
    let bodyBytes = 0;
    req.on("data", (chunk: Buffer) => (bodyBytes += chunk.length));
    req.on("end", () => {
      hits++;
      if (!sizeNumbers.has(bodyBytes)) sizeNumbers.set(bodyBytes, sizeNumbers.size + 1);
      if (fail || failPieces.has(sizeNumbers.get(bodyBytes)!)) {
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

  // (b) configuration through the environment, before the extension is imported. The extension reads the
  // config file again on every start, so a scenario can rewrite it.
  const configFile = join(tmp, "config.json");
  const baseConfig = {
    shortcut: ["ctrl+shift+m", "alt+m"],
    replacements: { commander: "Kommander", "cube ctl": "kubectl" },
  };
  const writeConfig = (extra: Record<string, unknown> = {}) =>
    writeFileSync(configFile, JSON.stringify({ ...baseConfig, ...extra }));
  writeConfig();
  process.env.PI_DICTATE_CONFIG = configFile;
  process.env.PI_DICTATE_HOME = tmp;
  process.env.PI_DICTATE_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.PI_DICTATE_MODEL = "stub";
  process.env.PI_DICTATE_API_KEY_ENV = "PI_DICTATE_CHECK_KEY";
  process.env.PI_DICTATE_CHECK_KEY = KEY_VALUE;
  process.env.PI_DICTATE_MIC = "file:" + sample;
  delete process.env.PI_DICTATE_SHORTCUT;
  // No on-device fallback in the scenarios that are about the endpoint itself.
  process.env.PI_DICTATE_FALLBACK = "none";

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

  // (g2) partial failure: piece 2 fails twice, so the text around it lands with a marker and only the
  // failed span is kept; the retry shortcut puts its text where the marker stood and drops the file.
  editor = "before after";
  cursor = 7;
  sizeNumbers = new Map();
  failPieces.add(2);
  writeConfig({ pieceMinSec: 2, pieceMaxSec: 6 });
  await toggle();
  let partialMs = 0;
  while (editor === "before after" && partialMs < 40_000) {
    await sleep(250);
    partialMs += 250;
  }
  await sleep(500);
  assert.match(
    editor,
    /^before hello Kommander \d+ \[…untranscribed \d+:\d\d-\d+:\d\d…\] hello Kommander \d+ after$/,
    `the editor holds the text around a gap marker: ${JSON.stringify(editor)}`,
  );
  const spans = await wavsIn(dir);
  assert.equal(spans.length, 1, `exactly one span .wav is kept: ${JSON.stringify(spans)}`);
  assert.match(spans[0]!, /_\d{7}-\d{7}\.wav$/, `the kept file is named for its span: ${spans[0]}`);
  assert.ok(
    notes.some((nt) => nt.t === "warning" && nt.m.includes("/dictate retry")),
    "a warning note names /dictate retry",
  );
  failPieces.clear();
  await shortcuts.get("ctrl+shift+r").handler(ctx);
  assert.ok(!editor.includes("untranscribed"), `the marker is gone after the retry: ${JSON.stringify(editor)}`);
  assert.equal((editor.match(/hello Kommander/g) ?? []).length, 3, `three pieces of text: ${JSON.stringify(editor)}`);
  assert.ok(editor.endsWith(" after"), `the retry still ends before ' after': ${JSON.stringify(editor)}`);
  assert.equal((await wavsIn(dir)).length, 0, "no .wav is left after the retry");
  writeConfig();

  // (g3) endpoint down: with the on-device fallback on, the dictation is transcribed by Apple's
  // recogniser instead, nothing is kept and a warning says so.
  const appleOff = await appleUnavailable();
  if (appleOff) {
    console.log(`EXT-CHECK: the endpoint-down fallback scenario is skipped: ${appleOff}`);
  } else {
    editor = "before after";
    cursor = 7;
    fail = true;
    process.env.PI_DICTATE_FALLBACK = "apple";
    await toggle();
    await sleep(5000);
    await dictate("");
    const between = editor.slice("before ".length, editor.length - " after".length);
    assert.ok(editor.startsWith("before ") && editor.endsWith(" after"), `the on-device text sits between 'before ' and ' after': ${JSON.stringify(editor)}`);
    assert.match(between, /(test|dictat|sentence)/i, `the editor holds the on-device transcript: ${JSON.stringify(editor)}`);
    assert.equal((await wavsIn(dir)).length, 0, "no .wav is kept when the on-device fallback transcribed");
    assert.ok(
      notes.some((nt) => nt.t === "warning" && nt.m.includes("on-device")),
      "a warning note says the on-device recogniser was used",
    );
    fail = false;
    process.env.PI_DICTATE_FALLBACK = "none";
    writeConfig();
  }

  // (h) cancel: a recording in progress is discarded, nothing is sent and no .wav is kept.
  await toggle();
  await sleep(2000);
  const editorBeforeCancel = editor;
  const hitsBeforeCancel = hits;
  await dictate("cancel");
  assert.equal(editor, editorBeforeCancel, "the editor is unchanged after cancel");
  assert.equal((await wavsIn(dir)).length, 0, "no .wav is left after cancel");
  assert.equal(hits, hitsBeforeCancel, "cancel sends nothing to the endpoint");
  assert.ok(
    notes.some((nt) => nt.m.includes("recording discarded")),
    "cancel says the recording was discarded",
  );
  assert.equal(statuses[statuses.length - 1], undefined, "the REC status is cleared by cancel");

  // (i) status: the newest note names the endpoint, the key env var, the shortcuts and the replacements.
  await dictate("status");
  const st = notes[notes.length - 1].m;
  for (const want of ["baseUrl=", "PI_DICTATE_CHECK_KEY (set)", "shortcut=ctrl+shift+m,alt+m", "replacements=2"]) {
    assert.ok(st.includes(want), `status mentions ${want}: ${JSON.stringify(st)}`);
  }

  // (j) maxMinutes auto-stop: the recording stops and is transcribed without a stop call.
  writeConfig({ maxMinutes: 0.05 });
  const editorBeforeAuto = editor;
  await toggle();
  let autoStopMs = 0;
  while (editor === editorBeforeAuto && autoStopMs < 10_000) {
    await sleep(250);
    autoStopMs += 250;
  }
  assert.ok(editor.length > editorBeforeAuto.length, `auto-stop transcribed the piece: ${JSON.stringify(editor)}`);
  assert.equal((await wavsIn(dir)).length, 0, "no .wav is left after auto-stop");
  writeConfig();

  // (k) the non-TUI guard: every /dictate subcommand and the shortcut refuse to run outside the terminal.
  const rpc = { ...ctx, mode: "rpc" };
  for (const arg of ["", "cancel", "retry", "status"]) {
    const beforeNotes = notes.length;
    const beforeEditor = editor;
    const beforeHits = hits;
    const beforeStatuses = statuses.length;
    await commands.get("dictate").handler(arg, rpc);
    const added = notes.slice(beforeNotes);
    const label = `/${arg || "(no argument)"}`;
    assert.equal(added.length, 1, `${label} adds exactly one note outside the TUI`);
    assert.equal(added[0].t, "warning", `${label} warns outside the TUI`);
    assert.ok(added[0].m.includes("interactive terminal"), `${label} names the interactive terminal`);
    assert.equal(editor, beforeEditor, `${label} leaves the editor alone outside the TUI`);
    assert.equal(hits, beforeHits, `${label} sends nothing outside the TUI`);
    assert.equal(statuses.length, beforeStatuses, `${label} shows no status outside the TUI`);
  }
  {
    const beforeNotes = notes.length;
    const beforeEditor = editor;
    const beforeHits = hits;
    const beforeStatuses = statuses.length;
    await shortcuts.get("ctrl+shift+m").handler(rpc);
    const added = notes.slice(beforeNotes);
    assert.equal(added.length, 1, "the shortcut adds exactly one note outside the TUI");
    assert.equal(added[0].t, "warning", "the shortcut warns outside the TUI");
    assert.ok(added[0].m.includes("interactive terminal"), "the shortcut names the interactive terminal");
    assert.equal(editor, beforeEditor, "the shortcut leaves the editor alone outside the TUI");
    assert.equal(hits, beforeHits, "the shortcut sends nothing outside the TUI");
    assert.equal(statuses.length, beforeStatuses, "the shortcut shows no status outside the TUI");
  }

  // (l) shutdown while recording: the audio is kept, nothing is sent.
  const editorBeforeShutdown = editor;
  const hitsBeforeShutdown = hits;
  await toggle();
  await sleep(2500);
  await handlers.get("session_shutdown")({ type: "session_shutdown", reason: "quit" }, ctx);
  assert.equal((await wavsIn(dir)).length, 1, "exactly one .wav is kept when shutting down mid-recording");
  assert.equal(editor, editorBeforeShutdown, "the editor is unchanged by shutdown");
  assert.equal(hits, hitsBeforeShutdown, "shutdown sends nothing to the endpoint");

  // (m) the API key value is never printed, and the server closes.
  assert.ok(
    notes.every((nt) => !nt.m.includes(KEY_VALUE)),
    "the API key value is never printed",
  );
  server.close();
  server.closeAllConnections?.();
  console.log("EXT-CHECK OK");
  process.exit(0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.stack || e.message : e);
  process.exit(1);
});
