import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS, loadConfig } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { createTranscriber } from "../src/stt.ts";

const CFG: Config = {
  ...DEFAULTS,
  baseUrl: "http://stt.local/v1",
  model: "whisper-1",
  apiKeyEnv: "MY_KEY",
  language: "en",
  vocabulary: ["kubectl", "Nutanix"],
};

const WAV = Buffer.alloc(320);

function recorder() {
  const seen: { url: string; init: any }[] = [];
  const fetchImpl = (async (url: any, init: any) => {
    seen.push({ url: String(url), init });
    return new Response(JSON.stringify({ text: "hello" }));
  }) as unknown as typeof fetch;
  return { seen, fetchImpl };
}

test("request shape: url, method, auth header, form fields", async () => {
  const { seen, fetchImpl } = recorder();
  const tr = createTranscriber(CFG, { fetchImpl, env: { MY_KEY: "secret123" } });
  assert.equal(await tr(WAV), "hello");
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.url, "http://stt.local/v1/audio/transcriptions");
  assert.equal(seen[0]!.init.method, "POST");
  assert.equal(seen[0]!.init.headers.authorization, "Bearer secret123");
  const fd = seen[0]!.init.body as FormData;
  const file = fd.get("file") as File;
  assert.ok(file, "file field present");
  assert.equal(file.type, "audio/wav");
  assert.equal(file.name, "audio.wav");
  assert.equal(fd.get("model"), "whisper-1");
  assert.equal(fd.get("language"), "en");
  assert.ok(String(fd.get("prompt")).includes("kubectl"));
});

test("a 400 on prompt drops the prompt, warns once, and stays off", async () => {
  const promptsSeen: boolean[] = [];
  const warns: string[] = [];
  const fetchImpl = (async (_url: any, init: any) => {
    const fd = init.body as FormData;
    const hasPrompt = fd.has("prompt");
    promptsSeen.push(hasPrompt);
    if (hasPrompt) return new Response(JSON.stringify({ error: { message: "unknown field: prompt" } }), { status: 400 });
    return new Response(JSON.stringify({ text: "hello" }));
  }) as unknown as typeof fetch;

  const tr = createTranscriber(CFG, { fetchImpl, env: { MY_KEY: "secret123" }, onWarn: (m) => warns.push(m) });
  assert.equal(await tr(WAV), "hello");
  assert.equal(warns.length, 1);
  assert.match(warns[0]!, /prompt/);
  assert.deepEqual(promptsSeen, [true, false]);

  assert.equal(await tr(WAV), "hello");
  assert.deepEqual(promptsSeen, [true, false, false]);
  assert.equal(warns.length, 1);
});

test("a 500 throws with the status and never the key", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: "server is unwell" } }), { status: 500 })) as unknown as typeof fetch;
  const tr = createTranscriber(CFG, { fetchImpl, env: { MY_KEY: "secret123" } });
  await assert.rejects(
    () => tr(WAV),
    (e: Error) => {
      assert.match(e.message, /500/);
      assert.ok(!e.message.includes("secret123"), "the key must not leak into errors");
      return true;
    },
  );
});

test("an unset key env throws naming the variable", async () => {
  const { fetchImpl } = recorder();
  const tr = createTranscriber(CFG, { fetchImpl, env: {} });
  await assert.rejects(() => tr(WAV), /MY_KEY/);
});

test("loadConfig: env overrides, trailing slashes, vocabulary split", () => {
  const cfg = loadConfig({
    PI_DICTATE_CONFIG: "/nonexistent.json",
    PI_DICTATE_BASE_URL: "http://x/v1/",
    PI_DICTATE_VOCAB: "a, b,,c",
  });
  assert.equal(cfg.baseUrl, "http://x/v1");
  assert.deepEqual(cfg.vocabulary, ["a", "b", "c"]);
});

test("a 404 with an empty body says not found and points at baseUrl and model", async () => {
  const fetchImpl = (async () => new Response("", { status: 404 })) as unknown as typeof fetch;
  const tr = createTranscriber(CFG, { fetchImpl, env: { MY_KEY: "secret123" } });
  await assert.rejects(() => tr(WAV), (e: Error) => {
    assert.match(e.message, /^STT HTTP 404: not found/);
    assert.match(e.message, /baseUrl/);
    assert.ok(!e.message.includes("secret123"));
    return true;
  });
});

test("a 401 with an empty body names the key env var and never the key", async () => {
  const fetchImpl = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
  const tr = createTranscriber(CFG, { fetchImpl, env: { MY_KEY: "secret123" } });
  await assert.rejects(() => tr(WAV), (e: Error) => {
    assert.match(e.message, /^STT HTTP 401: unauthorized/);
    assert.match(e.message, /MY_KEY/);
    assert.ok(!e.message.includes("secret123"), "the key must not leak into errors");
    return true;
  });
});

test("a 500 with an empty body is a server error; a JSON body keeps its message", async () => {
  const bare = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
  const trBare = createTranscriber(CFG, { fetchImpl: bare, env: { MY_KEY: "secret123" } });
  await assert.rejects(() => trBare(WAV), /^Error: STT HTTP 500: server error$/);

  const json = (async () =>
    new Response(JSON.stringify({ error: { message: "model whisper-9 is not loaded" } }), { status: 500 })) as unknown as typeof fetch;
  const trJson = createTranscriber(CFG, { fetchImpl: json, env: { MY_KEY: "secret123" } });
  await assert.rejects(() => trJson(WAV), /^Error: STT HTTP 500: model whisper-9 is not loaded$/);
});
