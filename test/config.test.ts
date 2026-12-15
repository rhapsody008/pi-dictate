import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configProblems, DEFAULTS, loadConfig } from "../src/config.ts";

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

test("removeFillers defaults to true, the file can turn it off, the env wins", () => {
  const missing = join(dir, "missing.json");
  assert.equal(loadConfig({ PI_DICTATE_CONFIG: missing }).removeFillers, true);
  assert.equal(loadConfig({ PI_DICTATE_CONFIG: withConfig("nofill.json", { removeFillers: false }) }).removeFillers, false);
  for (const off of ["0", "false", "no", "off", "FALSE"]) {
    assert.equal(loadConfig({ PI_DICTATE_CONFIG: missing, PI_DICTATE_REMOVE_FILLERS: off }).removeFillers, false, off);
  }
  // On again over a file that turned it off.
  assert.equal(
    loadConfig({ PI_DICTATE_CONFIG: withConfig("nofill2.json", { removeFillers: false }), PI_DICTATE_REMOVE_FILLERS: "1" })
      .removeFillers,
    true,
  );
  assert.equal(loadConfig({ PI_DICTATE_CONFIG: missing, PI_DICTATE_REMOVE_FILLERS: "yes" }).removeFillers, true);
});

test("configProblems: no endpoint at all is fine when the fallback is apple, a problem otherwise", () => {
  const noServer = { ...DEFAULTS, baseUrl: "", model: "" };
  assert.deepEqual(configProblems({ ...noServer, fallback: "apple" }), []);
  const none = configProblems({ ...noServer, fallback: "none" });
  assert.equal(none.length, 1);
  assert.ok(none[0]!.includes('"fallback": "apple"'), none[0]);
});

test("configProblems: exactly one of baseUrl and model set is always a problem", () => {
  const onlyBase = configProblems({ ...DEFAULTS, baseUrl: "http://x/v1", model: "", fallback: "apple" });
  assert.equal(onlyBase.length, 1);
  assert.match(onlyBase[0]!, /model is not set/);
  const onlyModel = configProblems({ ...DEFAULTS, baseUrl: "", model: "m", fallback: "apple" });
  assert.equal(onlyModel.length, 1);
  assert.match(onlyModel[0]!, /baseUrl is not set/);
  assert.deepEqual(configProblems({ ...DEFAULTS, baseUrl: "http://x/v1", model: "m" }), []);
});
