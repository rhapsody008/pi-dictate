import assert from "node:assert/strict";
import test from "node:test";
import { chunkText, insertDictation, type EditorUi } from "../src/insert.ts";

/** A fake editor: pasteToEditor inserts at the cursor, setEditorText replaces everything. */
function fakeEditor(initial = "") {
  const ed = {
    text: initial,
    cursor: initial.length,
    pastes: [] as string[],
    sets: 0,
  };
  const ui: EditorUi = {
    getEditorText: () => ed.text,
    setEditorText: (t: string) => {
      ed.text = t;
      ed.cursor = t.length;
      ed.sets++;
    },
    pasteToEditor: (t: string) => {
      ed.text = ed.text.slice(0, ed.cursor) + t + ed.text.slice(ed.cursor);
      ed.cursor += t.length;
      ed.pastes.push(t);
    },
  };
  return { ed, ui };
}

test("empty editor gets the text only", () => {
  const { ed, ui } = fakeEditor("");
  assert.equal(insertDictation(ui, "foo"), "cursor");
  assert.equal(ed.text, "foo");
  assert.equal(ed.sets, 0);
});

test("cursor at the end of a word adds the separating space", () => {
  const { ed, ui } = fakeEditor("check");
  assert.equal(insertDictation(ui, "foo"), "cursor");
  assert.equal(ed.text, "check foo");
});

test("cursor after a trailing space pastes without rewriting", () => {
  const { ed, ui } = fakeEditor("check ");
  assert.equal(insertDictation(ui, "foo"), "cursor");
  assert.equal(ed.text, "check foo");
  assert.equal(ed.sets, 0);
});

test("cursor in the middle of a sentence lands between the words", () => {
  const { ed, ui } = fakeEditor("before after");
  ed.cursor = 7;
  assert.equal(insertDictation(ui, "foo"), "cursor");
  assert.equal(ed.text, "before foo after");
  assert.equal(ed.sets, 0);
});

test("cursor inside a word is spaced on both sides", () => {
  const { ed, ui } = fakeEditor("check the cluster");
  ed.cursor = 10;
  assert.equal(insertDictation(ui, "cool stuff"), "cursor");
  assert.equal(ed.text, "check the cool stuff cluster");
  assert.equal(ed.sets, 0);
});

test("long text is pasted in chunks under the paste-marker threshold", () => {
  const words: string[] = [];
  let n = 0;
  while (words.join(" ").length < 2500) words.push(`word${n++}`);
  const text = words.join(" ");
  const { ed, ui } = fakeEditor("");
  assert.equal(insertDictation(ui, text), "cursor");
  assert.ok(ed.pastes.length > 1, `pasted in several chunks: ${ed.pastes.length}`);
  for (const p of ed.pastes) assert.ok(p.length <= 1000, `chunk is <= 1000 chars: ${p.length}`);
  assert.equal(ed.text, text);
});

test("chunkText keeps every character", () => {
  const text = "alpha beta gamma delta epsilon zeta eta theta iota kappa";
  assert.equal(chunkText(text, 12).join(""), text);
  for (const c of chunkText(text, 12)) assert.ok(c.length <= 12);
});

test("a ui without pasteToEditor appends and reports it", () => {
  let editor = "check";
  const ui: EditorUi = {
    getEditorText: () => editor,
    setEditorText: (t: string) => {
      editor = t;
    },
  };
  assert.equal(insertDictation(ui, "foo"), "append");
  assert.equal(editor, "check foo");
});
