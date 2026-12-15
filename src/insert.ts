// Inserts a transcript into the pi editor at the cursor through ctx.ui.pasteToEditor, falling back to
// appending with setEditorText when pasting is not available. No imports on purpose.

export interface EditorUi {
  getEditorText(): string;
  setEditorText(text: string): void;
  pasteToEditor?: (text: string) => void;
}

/** A single paste over 1000 characters is collapsed by pi into a `[paste #n ...]` marker. */
export const PASTE_CHUNK = 800;

/** Splits text at spaces into chunks of at most `max` characters; `chunks.join('')` equals `text`. */
export function chunkText(text: string, max = PASTE_CHUNK): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf(" ", max);
    if (cut <= 0) cut = max;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  chunks.push(rest);
  return chunks;
}

/** Inserts `text` at the cursor; returns 'cursor' if it landed there, 'append' if it was appended. */
export function insertDictation(ui: EditorUi, text: string): "cursor" | "append" {
  const before = ui.getEditorText();
  const append = (): void => {
    ui.setEditorText(before.trim() ? before.trimEnd() + " " + text : text);
  };
  if (typeof ui.pasteToEditor !== "function") {
    append();
    return "append";
  }
  for (const c of chunkText(text)) ui.pasteToEditor!(c);
  const after = ui.getEditorText();
  const added = after.length - before.length;
  if (after === before) {
    append();
    return "append";
  }
  // Find the index where the pasted text was inserted: prefixes and suffixes still match around it.
  let i = -1;
  for (let k = 0; k <= before.length; k++) {
    if (
      before.slice(0, k) === after.slice(0, k) &&
      before.slice(k) === after.slice(k + added) &&
      after.slice(k, k + added).endsWith(text)
    ) {
      i = k;
      break;
    }
  }
  if (i < 0) return "cursor";
  const needLead = i > 0 && !/\s/.test(before[i - 1]) && !/^\s/.test(after.slice(i, i + added));
  const needTrail = i < before.length && !/\s/.test(before[i]);
  // A setEditorText rewrite would lose collapsed paste content, so only add trailing space then.
  if (!needLead || /\[paste #\d+/.test(before)) {
    if (needTrail) ui.pasteToEditor!(" ");
    return "cursor";
  }
  ui.setEditorText(before.slice(0, i) + " " + text + (needTrail ? " " : "") + before.slice(i));
  return "cursor";
}
