import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { applyReplacements, normalizeReplacements } from "../src/replace.ts";
import { createTranscriber } from "../src/stt.ts";

test("case-insensitive whole-word replacement, punctuation untouched", () => {
  assert.equal(
    applyReplacements("ask the commander, then Commander.", [{ from: "commander", to: "Kommander" }]),
    "ask the Kommander, then Kommander.",
  );
});

test("partial words are left alone", () => {
  assert.equal(applyReplacements("commanders and subcommander", [{ from: "commander", to: "Kommander" }]), "commanders and subcommander");
});

test("longest phrase wins and whitespace between words is flexible", () => {
  assert.equal(
    applyReplacements("run Cube  CTL get pods", [
      { from: "cube", to: "X" },
      { from: "cube ctl", to: "kubectl" },
    ]),
    "run kubectl get pods",
  );
});

test("a $ in the replacement stays literal", () => {
  assert.equal(applyReplacements("cost is two", [{ from: "two", to: "$1" }]), "cost is $1");
});

test("regex metacharacters in the pattern are escaped", () => {
  assert.equal(applyReplacements("i like c++.", [{ from: "c++", to: "cpp" }]), "i like cpp.");
});

test("normalizeReplacements: object form equals array form, junk is empty", () => {
  assert.deepEqual(normalizeReplacements({ commander: "Kommander" }), normalizeReplacements([{ from: "commander", to: "Kommander" }]));
  assert.deepEqual(normalizeReplacements("junk"), []);
  assert.deepEqual(normalizeReplacements([{ from: "  ", to: "x" }]), []);
});

test("the transcriber applies the configured replacements", async () => {
  const fetchImpl = (async () => new Response(JSON.stringify({ text: "ask commander" }))) as unknown as typeof fetch;
  const tr = createTranscriber(
    { ...DEFAULTS, baseUrl: "http://x/v1", model: "m", apiKeyEnv: "", replacements: [{ from: "commander", to: "Kommander" }] },
    { fetchImpl },
  );
  assert.equal(await tr(Buffer.alloc(320)), "ask Kommander");
});
