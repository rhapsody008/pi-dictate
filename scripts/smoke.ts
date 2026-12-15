// End-to-end smoke, no microphone needed: a generated sample is played through ffmpeg as the input
// device, cut at its pauses, and each piece transcribed (stub or a real endpoint).

import { configProblems, loadConfig } from "../src/config.ts";
import { buildPrompt, createTranscriber } from "../src/stt.ts";
import { piecewiseLive } from "../src/piecewise.ts";
import { MIC_RATE, startMic } from "../src/mic.ts";
import { makeSample } from "./sample.ts";

const fail = (message: string): never => {
  console.error(message);
  return process.exit(1);
};

const cfg = loadConfig();
const problems = configProblems(cfg);
const key = cfg.apiKeyEnv ? process.env[cfg.apiKeyEnv] : undefined;
const canLive = problems.length === 0 && (cfg.apiKeyEnv === "" || !!key);
const mode = process.argv.includes("--live") ? "live" : process.argv.includes("--stub") ? "stub" : canLive ? "live" : "stub";

if (mode === "live") {
  if (problems.length) fail(problems.join("\n"));
  if (cfg.apiKeyEnv && !key) fail(`${cfg.apiKeyEnv} is not set`);
}

const sample = await makeSample();
process.env.PI_DICTATE_MIC = `file:${sample}`;

const warnings: string[] = [];
let pieces = 0;
let n = 0;
const transcribe =
  mode === "live"
    ? createTranscriber(cfg, { onWarn: (m) => warnings.push(m) })
    : async (wav: Buffer) =>
        `piece${++n}(${Math.round((wav.length - 44) / 32)}ms)`;

const live = piecewiseLive(transcribe, MIC_RATE, { minMs: 2000, maxMs: 6000 });
const t0 = Date.now();
live.onFinal = (segment) => {
  pieces++;
  console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] ${segment}`);
};

let endResolve: () => void = () => {};
const ended = new Promise<void>((r) => {
  endResolve = r;
});

await startMic((pcm) => live.write(pcm), (message) => fail(message), { onEnd: () => endResolve() }).catch((e: Error) =>
  fail(e.message),
);
const timer = setTimeout(() => fail("the sample did not finish playing within 60 s"), 60_000);
await ended;
clearTimeout(timer);

const result = await live.end().catch((e: Error) => fail(`transcription failed: ${e.message}`));

const promptSent = buildPrompt(cfg.vocabulary) !== "";
const promptAccepted = !promptSent ? "not-sent" : warnings.some((w) => w.includes("prompt")) ? "no" : "yes";

console.log(`MODE=${mode}`);
console.log(`PIECES=${pieces}`);
console.log(`TEXT=${result.text}`);
if (mode === "live") {
  console.log(`LANGUAGE=${cfg.language || "(none)"}`);
  console.log(`PROMPT_ACCEPTED=${promptAccepted}`);
  for (const w of warnings) console.log(`WARN=${w}`);
}

if (pieces < 2) fail(`expected at least 2 pieces, got ${pieces}`);
if (result.gaps.length > 0) fail(`pieces failed twice and left a gap: ${result.text}`);
if (!result.text.trim()) fail("the transcript is empty");
if (mode === "live" && !/(test|dictat|fox|cluster)/i.test(result.text))
  fail(`the transcript matches none of the sample's words: ${result.text}`);
process.exit(0);
