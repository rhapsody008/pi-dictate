// On-device (Apple) recognition check without a microphone: the generated sample is transcribed by
// the Swift helper alone, and then as the fallback of a primary transcriber that always fails.

import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appleUnavailable, createAppleTranscriber } from "../src/apple.ts";
import { type Config, DEFAULTS } from "../src/config.ts";
import { type Transcriber, withFallback } from "../src/fallback.ts";
import { transcribeAll } from "../src/piecewise.ts";
import { makeSample } from "./sample.ts";

const SAMPLE_WORDS = /(test|dictat|fox|cluster)/i;

async function main(): Promise<void> {
  const reason = await appleUnavailable();
  if (reason) {
    console.log(`APPLE-CHECK SKIP: ${reason}`);
    return;
  }
  // A throwaway state dir, so the helper is compiled there and the real one is left alone.
  process.env.PI_DICTATE_HOME = await mkdtemp(join(tmpdir(), "pi-dictate-apple-check-"));
  const cfg: Config = { ...DEFAULTS, language: "en", fallback: "apple" };
  const apple = createAppleTranscriber(cfg);
  const bytes = await readFile(await makeSample());

  // (a) the helper alone on the sample file.
  const alone = await apple(bytes);
  console.log(`APPLE=${alone}`);
  if (!SAMPLE_WORDS.test(alone)) throw new Error(`the helper's transcript matches none of the sample's words: ${alone}`);

  // (b) the same sample in pieces, through the fallback of a primary that always fails.
  const primary: Transcriber = async () => {
    throw new Error("the primary transcriber always fails in this check");
  };
  const res = await transcribeAll(bytes.subarray(44), 16000, withFallback(primary, apple, { retryDelayMs: 10 }), {
    minMs: 2000,
    maxMs: 6000,
  });
  console.log(`APPLE-FALLBACK=${res.text}`);
  if (res.gaps.length) throw new Error(`${res.gaps.length} gap(s) left by the fallback: ${res.text}`);
  if (!SAMPLE_WORDS.test(res.text))
    throw new Error(`the fallback's transcript matches none of the sample's words: ${res.text}`);
  console.log("APPLE-CHECK OK");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
