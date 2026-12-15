// Transcript replacements: a word or phrase in the transcript is swapped for another, case-insensitively
// and only as a whole word/phrase. No imports on purpose: config.ts and stt.ts both use it.

export interface Replacement {
  from: string;
  to: string;
}

/** Accepts `[{from, to}]` or `{from: to}`; anything else, and entries with a blank `from`, are dropped. */
export function normalizeReplacements(raw: unknown): Replacement[] {
  const out: Replacement[] = [];
  const add = (from: unknown, to: unknown): void => {
    if (typeof from !== "string" || typeof to !== "string") return;
    const f = from.trim();
    if (!f) return;
    out.push({ from: f, to });
  };
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (item && typeof item === "object") add((item as any).from, (item as any).to);
    }
  } else if (raw && typeof raw === "object") {
    for (const [from, to] of Object.entries(raw as Record<string, unknown>)) add(from, to);
  }
  return out;
}

export function applyReplacements(text: string, list: Replacement[]): string {
  if (!list.length) return text;
  const sorted = [...list].sort((a, b) => b.from.length - a.from.length);
  let out = text;
  for (const { from, to } of sorted) {
    const pattern = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, "giu");
    out = out.replace(re, () => to);
  }
  return out;
}
