// Kept recordings: a dictation whose transcription failed is written to disk as a WAV so that
// /dictate retry can send it again. Kept for 7 days, deleted as soon as it is transcribed.

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stateDir } from "./config.ts";
import { pcmToWav } from "./piecewise.ts";

/** Where kept recordings live: <stateDir>/recordings. */
export function recordingsDir(): string {
  return join(stateDir(), "recordings");
}

/** Names of the kept recordings, oldest first (the ISO timestamp in the name sorts by time). */
function wavNames(): string[] {
  try {
    return readdirSync(recordingsDir())
      .filter((f) => f.endsWith(".wav"))
      .sort();
  } catch {
    return [];
  }
}

/** Writes the PCM as a WAV in recordingsDir() (private to the user) and returns its path. */
export function saveRecording(pcm: Buffer, rate: number): string {
  const dir = recordingsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, new Date().toISOString().replace(/[:.]/g, "-") + ".wav");
  writeFileSync(path, pcmToWav(pcm, rate), { mode: 0o600 });
  return path;
}

/** The newest kept recording, or undefined when there is none. */
export function latestRecording(): string | undefined {
  const names = wavNames();
  return names.length ? join(recordingsDir(), names[names.length - 1]!) : undefined;
}

/** The PCM of a WAV written by saveRecording (the 44-byte header is dropped). */
export function readRecordingPcm(path: string): Buffer {
  return readFileSync(path).subarray(44);
}

export function removeRecording(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // already gone
  }
}

export function countRecordings(): number {
  return wavNames().length;
}

/** Drops kept recordings older than maxAgeDays. */
export function pruneRecordings(maxAgeDays = 7): void {
  const cutoff = Date.now() - maxAgeDays * 24 * 3600 * 1000;
  const dir = recordingsDir();
  for (const name of wavNames()) {
    const path = join(dir, name);
    try {
      if (statSync(path).mtimeMs < cutoff) unlinkSync(path);
    } catch {
      // ignore
    }
  }
}
