// Piecewise transcription for recognisers that only transcribe whole recordings: the PCM is cut into
// pieces at pauses and each piece is sent as soon as it ends.
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

/** A piece is cut at the first pause after this much audio… */
export const PIECE_MIN_MS = 50_000;
/** …or, with no pause, at the quietest moment of its last PIECE_SEARCH_MS once it is this long. */
export const PIECE_MAX_MS = 75_000;
const PIECE_SEARCH_MS = 15_000;
/** This much audio below VOICE_LEVEL is a pause. */
const PIECE_PAUSE_MS = 700;
/** Peak level of speech (as the level meter counts it). */
const VOICE_LEVEL = 0.04;
/** A piece that never gets above this (about -46 dBFS) is silence: it isn't sent. */
const QUIET_PIECE = 0.005;

/** Wraps raw s16le mono PCM in a WAV header. */
export function pcmToWav(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** A piece that failed twice: its audio and where it sat in the recording. */
export interface Gap {
  startMs: number;
  endMs: number;
  pcm: Buffer;
  error: string;
}

/** What a whole dictation resolved to: the text (gap markers included), the gaps and how many pieces gave text. */
export interface PiecewiseResult {
  text: string;
  gaps: Gap[];
  transcribed: number;
}

/** `m:ss`. */
export function clock(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

/** The marker left in the transcript for a gap: `[…untranscribed 0:52-1:47…]` (start floored, end ceiled). */
export function gapMarker(startMs: number, endMs: number): string {
  const from = clock(Math.floor(startMs / 1000) * 1000);
  const to = clock(Math.ceil(endMs / 1000) * 1000);
  return `[…untranscribed ${from}-${to}…]`;
}

/** Peak level of an s16le chunk, 0..1. */
export function peakOf(pcm: Buffer): number {
  let peak = 0;
  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const v = Math.abs(pcm.readInt16LE(i));
    if (v > peak) peak = v;
  }
  return peak / 32768;
}

export interface PiecewiseLive {
  /** Feed s16le mono PCM at the rate given to piecewiseLive. */
  write(pcm: Buffer): void;
  /** Ends input; resolves with the text and the gaps, or rejects when the recording was cancelled. */
  end(): Promise<PiecewiseResult>;
  cancel(): void;
  /** Everything transcribed so far. */
  onPartial: (text: string) => void;
  /** A piece's settled text, in order. */
  onFinal?: (segment: string) => void;
  /** A piece that failed twice, in order. */
  onGap?: (gap: Gap) => void;
}

/**
 * Live recognition with a recogniser that only transcribes whole recordings: the PCM is cut into
 * pieces at pauses (minMs..maxMs), each transcribed as soon as it ends (concurrently, delivered in
 * order). Each piece's text is a final (onFinal) and everything so far a partial; `end()` transcribes
 * the rest and resolves with all of it. A piece that fails is tried once more after retryDelayMs; if
 * it fails again it becomes a gap (onGap): the text around it is kept and a marker stands in its place.
 *
 * Input is re-framed into fixed 100 ms frames, so where the pieces are cut does not depend on how the
 * caller chunks its writes.
 */
export function piecewiseLive(
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>,
  rate: number,
  opts: { minMs?: number; maxMs?: number; retryDelayMs?: number; offsetMs?: number } = {},
): PiecewiseLive {
  const minMs = opts.minMs ?? PIECE_MIN_MS;
  const maxMs = opts.maxMs ?? PIECE_MAX_MS;
  const retryDelayMs = opts.retryDelayMs ?? 1000;
  const offsetMs = opts.offsetMs ?? 0;
  const perMs = (rate * 2) / 1000;
  const frameBytes = (rate * 2) / 10;
  const ctrl = new AbortController();
  let chunks: { pcm: Buffer; level: number }[] = [];
  let carry = Buffer.alloc(0);
  let bytes = 0;
  let quiet = 0;
  let ended = false;
  let chain: Promise<void> = Promise.resolve();
  const finals: string[] = [];
  /** In piece order: the text of each piece that was transcribed, the gap of each that failed. */
  const parts: ({ text: string } | { gap: Gap })[] = [];
  /** Bytes consumed by every piece so far (silent ones too), so each piece knows its place. */
  let cutBytes = 0;

  const attempt = async (wav: Buffer): Promise<string> => {
    try {
      return await transcribe(wav, ctrl.signal);
    } catch (e) {
      if (ctrl.signal.aborted) throw e;
      await new Promise((r) => setTimeout(r, retryDelayMs));
      return transcribe(wav, ctrl.signal);
    }
  };

  /** Sends chunks[0..n) as one piece; the rest starts the next one. */
  const cut = (n: number) => {
    const piece = chunks.slice(0, n);
    chunks = chunks.slice(n);
    const startMs = Math.round(offsetMs + cutBytes / perMs);
    cutBytes += piece.reduce((s, c) => s + c.pcm.length, 0);
    const endMs = Math.round(offsetMs + cutBytes / perMs);
    bytes = chunks.reduce((s, c) => s + c.pcm.length, 0);
    quiet = 0;
    if (!piece.some((c) => c.level >= QUIET_PIECE)) return;
    const pcm = Buffer.concat(piece.map((c) => c.pcm));
    const job = attempt(pcmToWav(pcm, rate));
    job.catch(() => {});
    chain = chain.then(async () => {
      try {
        const text = (await job).replace(/\s+/g, " ").trim();
        if (!text || ctrl.signal.aborted) return;
        parts.push({ text });
        finals.push(text);
        live.onFinal?.(text);
        live.onPartial(finals.join(" "));
      } catch (e) {
        if (ctrl.signal.aborted) return;
        const gap: Gap = { startMs, endMs, pcm, error: e instanceof Error ? e.message : String(e) };
        parts.push({ gap });
        live.onGap?.(gap);
      }
    });
  };

  /** The original per-chunk logic: one chunk is one frame of audio. */
  const feed = (pcm: Buffer) => {
    if (ended || ctrl.signal.aborted || !pcm.length) return;
    const level = peakOf(pcm);
    chunks.push({ pcm, level });
    bytes += pcm.length;
    quiet = level < VOICE_LEVEL ? quiet + pcm.length : 0;
    const ms = bytes / perMs;
    if (ms >= minMs && quiet >= PIECE_PAUSE_MS * perMs) return cut(chunks.length);
    if (ms < maxMs) return;
    // No pause: cut after the quietest chunk of the last stretch (the latest of equals).
    let best = chunks.length - 1;
    for (let i = chunks.length - 1, at = bytes; i >= 0 && at >= (maxMs - PIECE_SEARCH_MS) * perMs; at -= chunks[i]!.pcm.length, i--)
      if (chunks[i]!.level < chunks[best]!.level) best = i;
    cut(best + 1);
  };

  const live: PiecewiseLive = {
    onPartial: () => {},
    write(pcm) {
      if (ended || ctrl.signal.aborted || !pcm.length) return;
      carry = carry.length ? Buffer.concat([carry, pcm]) : Buffer.from(pcm);
      while (carry.length >= frameBytes) {
        const frame = carry.subarray(0, frameBytes);
        carry = carry.subarray(frameBytes);
        feed(Buffer.from(frame));
      }
    },
    async end() {
      if (!ended) {
        ended = true;
        const rest = carry.subarray(0, carry.length - (carry.length % 2));
        if (rest.length) feed(Buffer.from(rest));
        carry = Buffer.alloc(0);
        cut(chunks.length);
      }
      await chain;
      if (ctrl.signal.aborted) throw new Error("cancelled");
      // Neighbouring gaps are one gap: a piece cut in two that both failed reads as a single marker.
      const merged: ({ text: string } | { gap: Gap })[] = [];
      for (const p of parts) {
        const prev = merged[merged.length - 1];
        if ("gap" in p && prev && "gap" in prev && prev.gap.endMs === p.gap.startMs) {
          merged[merged.length - 1] = {
            gap: { ...prev.gap, endMs: p.gap.endMs, pcm: Buffer.concat([prev.gap.pcm, p.gap.pcm]) },
          };
        } else merged.push(p);
      }
      const gaps: Gap[] = [];
      let transcribed = 0;
      const text = merged
        .map((p) => {
          if ("text" in p) {
            transcribed++;
            return p.text;
          }
          gaps.push(p.gap);
          return gapMarker(p.gap.startMs, p.gap.endMs);
        })
        .join(" ");
      return { text, gaps, transcribed };
    },
    cancel() {
      ctrl.abort();
    },
  };
  return live;
}

/** Transcribes a whole recording in pieces; resolves with the text and the gaps. */
export async function transcribeAll(
  pcm: Buffer,
  rate: number,
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>,
  opts: { minMs?: number; maxMs?: number; retryDelayMs?: number; offsetMs?: number } = {},
): Promise<PiecewiseResult> {
  const live = piecewiseLive(transcribe, rate, opts);
  const sliceBytes = (rate * 2) / 10;
  for (let at = 0; at < pcm.length; at += sliceBytes) live.write(pcm.subarray(at, at + sliceBytes));
  return await live.end();
}
