import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { removeFillers } from "../src/fillers.ts";
import { createTranscriber } from "../src/stt.ts";

test("a filler between commas leaves one comma behind", () => {
  assert.equal(removeFillers("Okay, um, testing the latest version."), "Okay, testing the latest version.");
  assert.equal(
    removeFillers("the reason being, um, when I set the DHCP pool, um, I put the IP"),
    "the reason being, when I set the DHCP pool, I put the IP",
  );
});

test("a filler that starts a sentence is removed and the next word capitalised", () => {
  assert.equal(removeFillers("Um, let me see what is new."), "Let me see what is new.");
  assert.equal(removeFillers("I went home. Um, let me see."), "I went home. Let me see.");
});

test("several fillers of different kinds in one sentence", () => {
  assert.equal(
    removeFillers("Oh some, uh, fallback, um, policies mechanisms okay but, hmm, let's see"),
    "Oh some, fallback, policies mechanisms okay but, let's see",
  );
});

test("a filler with no comma after it is removed with its space", () => {
  assert.equal(removeFillers("that's why it gets, um He gets IP conflict"), "that's why it gets, He gets IP conflict");
});

test("a lone filler is empty", () => {
  assert.equal(removeFillers("Uh."), "");
});

test("whole words only, and other hesitations are left alone", () => {
  assert.equal(removeFillers("I bought an umbrella and hummus."), "I bought an umbrella and hummus.");
  assert.equal(removeFillers("ah, er, oh, like, it works."), "ah, er, oh, like, it works.");
});

test("the transcriber removes fillers before replacements, and only when enabled", async () => {
  const body = JSON.stringify({ text: "Um, ask the commander um about it." });
  const fetchImpl = (async () => new Response(body)) as unknown as typeof fetch;
  const cfg = { ...DEFAULTS, baseUrl: "http://x/v1", model: "m", apiKeyEnv: "", replacements: [{ from: "commander", to: "Kommander" }] };
  const on = createTranscriber({ ...cfg, removeFillers: true }, { fetchImpl });
  assert.equal(await on(Buffer.alloc(320)), "Ask the Kommander about it.");
  const off = createTranscriber({ ...cfg, removeFillers: false }, { fetchImpl });
  assert.equal(await off(Buffer.alloc(320)), "Um, ask the Kommander um about it.");
});
