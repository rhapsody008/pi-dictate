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
  /** Cut standalone filler words ("um", "uh", "hmm", ...) out of every transcript. */
  removeFillers: boolean;
  pieceMinSec: number;
  pieceMaxSec: number;
  timeoutSec: number;
  maxMinutes: number;
  /** On-device recognition to fall back on when the endpoint is down: Apple on macOS, nothing elsewhere. */
  fallback: "none" | "apple";
}

export const DEFAULTS: Config = {
  baseUrl: "",
  model: "",
  apiKeyEnv: "PI_DICTATE_API_KEY",
  language: "",
  vocabulary: [],
  shortcuts: ["ctrl+shift+m", "alt+m"],
  retryShortcuts: ["ctrl+shift+r"],
  replacements: [],
  removeFillers: true,
  pieceMinSec: 50,
  pieceMaxSec: 75,
  timeoutSec: 120,
  maxMinutes: 15,
  fallback: process.platform === "darwin" ? "apple" : "none",
};

/** Anything but `apple` means no fallback. */
const cleanFallback = (value: unknown): "none" | "apple" =>
  String(value).trim().toLowerCase() === "apple" ? "apple" : "none";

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

export function loadConfig(env: NodeJS.ProcessEnv = process.env, platform = process.platform): Config {
  const path = configPath(env);
  const cfg: Config = {
    ...DEFAULTS,
    vocabulary: [...DEFAULTS.vocabulary],
    shortcuts: [...DEFAULTS.shortcuts],
    retryShortcuts: [...DEFAULTS.retryShortcuts],
    replacements: [...DEFAULTS.replacements],
    fallback: platform === "darwin" ? "apple" : "none",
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
      if (typeof parsed.removeFillers === "boolean") cfg.removeFillers = parsed.removeFillers;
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
      if (parsed.fallback !== undefined) cfg.fallback = cleanFallback(parsed.fallback);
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

  if (env.PI_DICTATE_FALLBACK !== undefined) cfg.fallback = cleanFallback(env.PI_DICTATE_FALLBACK);

  // "0"/"false"/"no"/"off" turns filler removal off; anything else non-empty turns it on; empty keeps the file's value.
  if (env.PI_DICTATE_REMOVE_FILLERS !== undefined) {
    const v = env.PI_DICTATE_REMOVE_FILLERS.trim().toLowerCase();
    if (v) cfg.removeFillers = !["0", "false", "no", "off"].includes(v);
  }

  cfg.baseUrl = cfg.baseUrl.replace(/\/+$/, "");
  return cfg;
}

/** What still has to be filled in before dictation can work. */
export function configProblems(cfg: Config): string[] {
  const problems: string[] = [];
  const noBase = !cfg.baseUrl;
  const noModel = !cfg.model;
  // No endpoint at all and the on-device recogniser allowed: Apple-only dictation, nothing to fill in.
  if (noBase && noModel) {
    if (cfg.fallback === "apple") return problems;
    problems.push(
      'baseUrl and model are not set (set PI_DICTATE_BASE_URL and PI_DICTATE_MODEL, or add "fallback": "apple" to the config file to use on-device recognition only)',
    );
    return problems;
  }
  if (noBase) problems.push("baseUrl is not set (set PI_DICTATE_BASE_URL or add it to the config file)");
  if (noModel) problems.push("model is not set (set PI_DICTATE_MODEL or add it to the config file)");
  return problems;
}
