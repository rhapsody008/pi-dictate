import assert from "node:assert/strict";
import test from "node:test";
import { gapMarker, piecewiseLive, transcribeAll } from "../src/piecewise.ts";

const RATE = 16000;
const OPTS = { minMs: 1000, maxMs: 3000, retryDelayMs: 10 };

/** 440 Hz sine at amplitude 0.3, 16 kHz mono s16le. */
function tone(ms: number): Buffer {
  const n = (ms * RATE) / 1000;
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / RATE) * 0.3 * 32767), i * 2);
  return buf;
}

function silence(ms: number): Buffer {
  return Buffer.alloc(((ms * RATE) / 1000) * 2);
}

/** Speech, pause, speech, pause, speech. */
const INPUT = Buffer.concat([tone(1500), silence(1000), tone(1500), silence(1000), tone(1500)]);

const pcmBytes = (wavs: Buffer[]) => wavs.reduce((s, w) => s + w.length - 44, 0);

test("cuts at pauses: 3 pieces, valid WAVs, all audio kept", async () => {
  const wavs: Buffer[] = [];
  const live = piecewiseLive(async (wav) => {
    wavs.push(wav);
    return `p${wavs.length}`;
  }, RATE, OPTS);
  live.write(INPUT);
  const { text } = await live.end();
  assert.equal(wavs.length, 3);
  for (const wav of wavs) assert.equal(wav.subarray(0, 4).toString(), "RIFF");
  assert.equal(pcmBytes(wavs), INPUT.length);
  assert.equal(text, "p1 p2 p3");
});

test("pieces are delivered in order when an earlier one is slower", async () => {
  const finals: string[] = [];
  let n = 0;
  const live = piecewiseLive(
    async () => {
      const mine = ++n;
      await new Promise((r) => setTimeout(r, mine === 1 ? 300 : 10));
      return `p${mine}`;
    },
    RATE,
    OPTS,
  );
  live.onFinal = (s) => finals.push(s);
  live.write(INPUT);
  const { text } = await live.end();
  assert.equal(text, "p1 p2 p3");
  assert.deepEqual(finals, ["p1", "p2", "p3"]);
});

test("no pause: 7000 ms of tone gives at least 3 pieces, none longer than maxMs", async () => {
  const wavs: Buffer[] = [];
  const input = tone(7000);
  const live = piecewiseLive(async (wav) => {
    wavs.push(wav);
    return `p${wavs.length}`;
  }, RATE, OPTS);
  live.write(input);
  await live.end();
  assert.ok(wavs.length >= 3, `expected at least 3 pieces, got ${wavs.length}`);
  const maxBytes = (3000 * RATE * 2) / 1000;
  for (const wav of wavs) assert.ok(wav.length - 44 <= maxBytes, `piece of ${wav.length - 44} bytes exceeds maxMs`);
  assert.equal(pcmBytes(wavs), input.length);
});

test("a piece that fails once is retried and the full text is delivered", async () => {
  let n = 0;
  const { text } = await transcribeAll(
    INPUT,
    RATE,
    async () => {
      n++;
      if (n === 1) throw new Error("boom");
      return `p${n}`;
    },
    OPTS,
  );
  // Call 1 failed and was retried (4 calls in all); all three pieces were still delivered, in piece order.
  assert.equal(n, 4);
  const parts = text.split(" ");
  assert.equal(parts.length, 3);
  for (const part of parts) assert.match(part, /^p\d+$/);
});

test("pieces that always fail become one gap instead of failing the dictation", async () => {
  const res = await transcribeAll(
    INPUT,
    RATE,
    async () => {
      throw new Error("always broken");
    },
    OPTS,
  );
  assert.equal(res.transcribed, 0);
  assert.equal(res.gaps.length, 1, "the neighbouring failed pieces merge into one gap");
  assert.equal(res.gaps[0]!.error, "always broken");
  assert.equal(res.text, gapMarker(res.gaps[0]!.startMs, res.gaps[0]!.endMs));
  assert.equal(res.text.match(/\[…untranscribed /g)?.length, 1, `one marker: ${res.text}`);
});

test("only the middle piece failing: the text around it is kept and the gap carries its PCM", async () => {
  const lengths: number[] = [];
  const res = await transcribeAll(
    INPUT,
    RATE,
    async (wav) => {
      const len = wav.length;
      if (!lengths.includes(len)) lengths.push(len);
      if (len === lengths[1]) throw new Error("piece 2 is broken");
      return `p${lengths.indexOf(len) + 1}`;
    },
    OPTS,
  );
  assert.equal(res.transcribed, 2);
  assert.equal(res.gaps.length, 1);
  const gap = res.gaps[0]!;
  assert.equal(res.text, `p1 ${gapMarker(gap.startMs, gap.endMs)} p3`);
  assert.equal(gap.pcm.length, (gap.endMs - gap.startMs) * 32, "the gap keeps exactly its own audio");
});

test("silence is not sent", async () => {
  let calls = 0;
  const res = await transcribeAll(
    silence(3000),
    RATE,
    async () => {
      calls++;
      return "nope";
    },
    OPTS,
  );
  assert.equal(calls, 0);
  assert.equal(res.text, "");
  assert.equal(res.gaps.length, 0);
});
