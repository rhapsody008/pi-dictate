// A spoken test sample for the smoke scripts: generated with macOS `say` outside the repo,
// or taken from PI_DICTATE_SAMPLE.

import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findFfmpeg } from "../src/mic.ts";

const SAMPLE_TEXT =
  "Testing pi dictate, this is the first sentence of the test. [[slnc 1500]] The quick brown fox checks the cluster with kubectl. [[slnc 1500]] This is the third and last sentence of the dictation test.";

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 60_000 }, (e, _stdout, stderr) =>
      e ? reject(new Error(`${cmd} failed: ${String(stderr || e.message).trim().slice(0, 200)}`)) : resolve(),
    ),
  );
}

/** Path to a 16 kHz mono WAV of the test sentences, pauses included. */
export async function makeSample(): Promise<string> {
  const given = process.env.PI_DICTATE_SAMPLE;
  if (given) return given;
  if (process.platform !== "darwin")
    throw new Error("no sample: set PI_DICTATE_SAMPLE to a 16 kHz mono WAV (speech samples are generated on macOS only)");
  const ff = await findFfmpeg();
  if (!ff) throw new Error("pi-dictate needs ffmpeg for the microphone (brew install ffmpeg)");

  const dir = await mkdtemp(join(tmpdir(), "pi-dictate-sample-"));
  const aiff = join(dir, "sample.aiff");
  const wav = join(dir, "sample.wav");
  await run("say", ["-o", aiff, SAMPLE_TEXT]);
  await run(ff, ["-y", "-loglevel", "error", "-i", aiff, "-ar", "16000", "-ac", "1", wav]);
  return wav;
}
