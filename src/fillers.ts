// Filler removal: standalone disfluencies ("um", "uh", "hmm", ...) are cut out of the transcript, and the
// punctuation and spacing around them tidied up so the result reads naturally. Whole words only, and only
// the unambiguous ones: no "ah", "er", "oh" or "like". No imports on purpose: stt.ts and apple.ts use it.

const FILLER = /(?<![\p{L}\p{N}_])(?:mhm|umm|uhh|uhm|hmm|erm|um|uh|hm|mm)(?![\p{L}\p{N}_])/iu;

/** Upper-cases the first letter at or after `from`. */
function capitaliseNext(text: string, from: number): string {
  const m = /[\p{L}]/u.exec(text.slice(from));
  if (!m) return text;
  const at = from + m.index;
  return text.slice(0, at) + m[0].toUpperCase() + text.slice(at + 1);
}

export function removeFillers(text: string): string {
  let out = text;
  let removed = false;
  for (;;) {
    const m = FILLER.exec(out);
    if (!m) break;
    removed = true;
    let left = out.slice(0, m.index);
    let right = out.slice(m.index + m[0].length);
    const starting = left.trim() === "" || /[.!?…]["'”’)\]]?$/.test(left.trim());
    // A comma that only existed to set the filler off goes with it ("Okay, um, testing" -> "Okay, testing").
    right = right.replace(/^[ \t]*,[ \t]*/, "");
    // A filler that was a sentence of its own ("Um. Let me see") takes its full stop with it.
    if (starting) right = right.replace(/^[ \t]*[.!?]+[ \t]*/, "");
    if (left === "" || /[ \t]$/.test(left)) right = right.replace(/^[ \t]+/, "");
    if (right === "" || /^[.,!?;:]/.test(right)) {
      left = left.replace(/[ \t]+$/, "");
      if (/^[.!?…]/.test(right)) left = left.replace(/,$/, "");
    }
    out = left + right;
    if (starting) out = capitaliseNext(out, left.length);
  }
  // Nothing but the filler and its punctuation was there ("Uh.").
  if (removed && !/[\p{L}\p{N}]/u.test(out)) return "";
  return out;
}
