// Configuration for pi-dictate: defaults, the JSON file, and PI_DICTATE_* environment overrides.
// No endpoint, model or key is hardcoded anywhere.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { normalizeReplacements, type Replacement } from "./replace.ts";

export interface Config {
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  language: string;
  vocabulary: string[];
  shortcuts: string[];
  retryShortcuts: string[];
  replacements: Replacement[];
  pieceMinSec: number;
  pieceMaxSec: number;
  timeoutSec: number;
  maxMinutes: number;
}

export const DEFAULTS: Config = {
  baseUrl: "",
  model: "",
  apiKeyEnv: "PI_DICTATE_API_KEY",
  language: "",
  vocabulary: [],
  shortcuts: ["ctrl+shift+m"],
  retryShortcuts: ["ctrl+shift+r"],
  replacements: [],
  pieceMinSec: 50,
  pieceMaxSec: 75,
  timeoutSec: 120,
  maxMinutes: 15,
};

export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_DICTATE_CONFIG || join(homedir(), ".pi", "agent", "pi-dictate.json");
}

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.PI_DICTATE_HOME || join(homedir(), ".pi", "agent", "pi-dictate");
}

/** Trimmed, lower-case keys; blanks and duplicates dropped. */
function cleanKeys(list: unknown[]): string[] {
  const out: string[] = [];
  for (const x of list) {
    const k = String(x).trim().toLowerCase();
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const path = configPath(env);
  const cfg: Config = {
    ...DEFAULTS,
    vocabulary: [...DEFAULTS.vocabulary],
    shortcuts: [...DEFAULTS.shortcuts],
    retryShortcuts: [...DEFAULTS.retryShortcuts],
    replacements: [...DEFAULTS.replacements],
  };

  let raw: string | undefined;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    raw = undefined;
  }
  if (raw !== undefined) {
    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      throw new Error(`pi-dictate: could not parse config ${path}: ${(e as Error).message}`);
    }
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.baseUrl === "string") cfg.baseUrl = parsed.baseUrl;
      if (typeof parsed.model === "string") cfg.model = parsed.model;
      if (typeof parsed.apiKeyEnv === "string") cfg.apiKeyEnv = parsed.apiKeyEnv;
      if (typeof parsed.language === "string") cfg.language = parsed.language;
      if (Array.isArray(parsed.vocabulary)) cfg.vocabulary = parsed.vocabulary.map((w: unknown) => String(w));
      // The JSON key stays `shortcut`: a string is one key (never split on commas, so ctrl+, works).
      if (typeof parsed.shortcut === "string") {
        if (parsed.shortcut.trim()) cfg.shortcuts = cleanKeys([parsed.shortcut]);
      } else if (Array.isArray(parsed.shortcut)) {
        cfg.shortcuts = cleanKeys(parsed.shortcut);
      }
      if (parsed.replacements !== undefined) cfg.replacements = normalizeReplacements(parsed.replacements);
      // Like `shortcut`: a string is one key, an array is several.
      if (typeof parsed.retryShortcut === "string") {
        if (parsed.retryShortcut.trim()) cfg.retryShortcuts = cleanKeys([parsed.retryShortcut]);
      } else if (Array.isArray(parsed.retryShortcut)) {
        cfg.retryShortcuts = cleanKeys(parsed.retryShortcut);
      }
      if (typeof parsed.pieceMinSec === "number") cfg.pieceMinSec = parsed.pieceMinSec;
      if (typeof parsed.pieceMaxSec === "number") cfg.pieceMaxSec = parsed.pieceMaxSec;
      if (typeof parsed.timeoutSec === "number") cfg.timeoutSec = parsed.timeoutSec;
      if (typeof parsed.maxMinutes === "number") cfg.maxMinutes = parsed.maxMinutes;
    }
  }

  if (env.PI_DICTATE_BASE_URL !== undefined) cfg.baseUrl = env.PI_DICTATE_BASE_URL;
  if (env.PI_DICTATE_MODEL !== undefined) cfg.model = env.PI_DICTATE_MODEL;
  if (env.PI_DICTATE_API_KEY_ENV !== undefined) cfg.apiKeyEnv = env.PI_DICTATE_API_KEY_ENV;
  if (env.PI_DICTATE_LANGUAGE !== undefined) cfg.language = env.PI_DICTATE_LANGUAGE;
  if (env.PI_DICTATE_VOCAB !== undefined) {
    cfg.vocabulary = env.PI_DICTATE_VOCAB.split(",")
      .map((w) => w.trim())
      .filter((w) => w.length > 0);
  }
  if (env.PI_DICTATE_SHORTCUT !== undefined) {
    const keys = cleanKeys(env.PI_DICTATE_SHORTCUT.split(","));
    if (keys.length) cfg.shortcuts = keys;
  }
  if (env.PI_DICTATE_RETRY_SHORTCUT !== undefined) {
    const keys = cleanKeys(env.PI_DICTATE_RETRY_SHORTCUT.split(","));
    if (keys.length) cfg.retryShortcuts = keys;
  }

  cfg.baseUrl = cfg.baseUrl.replace(/\/+$/, "");
  return cfg;
}

/** What still has to be filled in before dictation can work. */
export function configProblems(cfg: Config): string[] {
  const problems: string[] = [];
  if (!cfg.baseUrl) problems.push("baseUrl is not set (set PI_DICTATE_BASE_URL or add it to the config file)");
  if (!cfg.model) problems.push("model is not set (set PI_DICTATE_MODEL or add it to the config file)");
  return problems;
}
