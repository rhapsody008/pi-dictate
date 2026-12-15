// Kept recordings: a dictation whose transcription failed is written to disk as a WAV so that
// /dictate retry can send it again. Kept for 7 days, deleted as soon as it is transcribed.

import { mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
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

/** A kept recording (or a span of one): its file, when it was recorded and where that span sat. */
export interface Kept {
  path: string;
  stamp: string;
  startMs?: number;
  endMs?: number;
}

/** Reads the stamp and span out of a kept file's name. */
export function parseKept(path: string): Kept {
  const name = basename(path).replace(/\.wav$/, "");
  const at = name.lastIndexOf("_");
  if (at >= 0) {
    const m = /^(\d+)-(\d+)$/.exec(name.slice(at + 1));
    if (m) return { path, stamp: name.slice(0, at), startMs: Number(m[1]), endMs: Number(m[2]) };
  }
  return { path, stamp: name };
}

/**
 * Writes the PCM as a WAV in recordingsDir() (private to the user) and returns its path. With a span,
 * the file is named `<stamp>_<startMs>-<endMs>.wav`, so retrying it can put it back in place.
 */
export function saveRecording(pcm: Buffer, rate: number, span?: { stamp: string; startMs: number; endMs: number }): string {
  const dir = recordingsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = span
    ? `${span.stamp}_${String(span.startMs).padStart(7, "0")}-${String(span.endMs).padStart(7, "0")}`
    : new Date().toISOString().replace(/[:.]/g, "-");
  const path = join(dir, name + ".wav");
  writeFileSync(path, pcmToWav(pcm, rate), { mode: 0o600 });
  return path;
}

/** Every kept file that shares the newest file's stamp (a recording and its spans), in name order. */
export function latestRecordings(): Kept[] {
  const names = wavNames();
  if (!names.length) return [];
  const dir = recordingsDir();
  const stamp = parseKept(join(dir, names[names.length - 1]!)).stamp;
  return names.map((n) => parseKept(join(dir, n))).filter((k) => k.stamp === stamp);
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
