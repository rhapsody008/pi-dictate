import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "pi-dictate-cfg-"));

function withConfig(name: string, body: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(body));
  return path;
}

test("no config file: default shortcut and no replacements", () => {
  const cfg = loadConfig({ PI_DICTATE_CONFIG: join(dir, "missing.json") });
  assert.deepEqual(cfg.shortcuts, ["ctrl+shift+m", "alt+m"]);
  assert.deepEqual(cfg.replacements, []);
});

test("fallback defaults to apple on macOS and none elsewhere", () => {
  const env = { PI_DICTATE_CONFIG: join(dir, "missing.json") };
  assert.equal(loadConfig(env, "darwin").fallback, "apple");
  assert.equal(loadConfig(env, "linux").fallback, "none");
});

test("a string shortcut is one key", () => {
  const cfg = loadConfig({ PI_DICTATE_CONFIG: withConfig("one.json", { shortcut: "alt+m" }) });
  assert.deepEqual(cfg.shortcuts, ["alt+m"]);
});

test("an array shortcut is lower-cased and de-duplicated", () => {
  const cfg = loadConfig({ PI_DICTATE_CONFIG: withConfig("many.json", { shortcut: ["Ctrl+Shift+M", "alt+m", "alt+m"] }) });
  assert.deepEqual(cfg.shortcuts, ["ctrl+shift+m", "alt+m"]);
});

test("the env shortcut is a comma-separated list", () => {
  const cfg = loadConfig({
    PI_DICTATE_CONFIG: join(dir, "missing.json"),
    PI_DICTATE_SHORTCUT: "ctrl+shift+m, alt+m",
  });
  assert.deepEqual(cfg.shortcuts, ["ctrl+shift+m", "alt+m"]);
});

test("replacements accept the object form", () => {
  const cfg = loadConfig({ PI_DICTATE_CONFIG: withConfig("rep.json", { replacements: { commander: "Kommander" } }) });
  assert.deepEqual(cfg.replacements, [{ from: "commander", to: "Kommander" }]);
});
