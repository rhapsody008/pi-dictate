// Apple on-device speech recognition (macOS 26+) through a small Swift helper that is compiled once
// into the state dir and driven like any other transcriber.
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { release, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Config, stateDir } from "./config.ts";
import { removeFillers } from "./fillers.ts";
import { applyReplacements } from "./replace.ts";

const SWIFT_SOURCE = fileURLToPath(new URL("./apple-stt.swift", import.meta.url));

function run(
  cmd: string,
  args: string[],
  opts: { timeout?: number; signal?: AbortSignal } = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { ...opts, maxBuffer: 8 * 1024 * 1024 }, (e, stdout, stderr) => {
      if (e) {
        (e as any).stdout = String(stdout ?? "");
        (e as any).stderr = String(stderr ?? "");
        reject(e);
        return;
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });
}

let unavailable: Promise<string | undefined> | undefined;

/** Why on-device recognition cannot run here, or undefined when it can (cached). */
export function appleUnavailable(): Promise<string | undefined> {
  unavailable ??= (async () => {
    if (process.platform !== "darwin") return `on-device recognition needs macOS (this is ${process.platform})`;
    const version = release();
    if (!(Number(version.split(".")[0]) >= 25))
      return `on-device recognition needs macOS 26 (this Mac is Darwin ${version})`;
    try {
      await run("xcrun", ["--find", "swiftc"], { timeout: 10_000 });
    } catch {
      return "on-device recognition needs the Swift compiler: run xcode-select --install";
    }
    return undefined;
  })();
  return unavailable;
}

let appleBuild: Promise<string> | undefined;

/** Compiles the helper once per source version into `<dir>/bin`. */
export function appleHelper(dir = stateDir()): Promise<string> {
  appleBuild ??= (async () => {
    const source = readFileSync(SWIFT_SOURCE);
    const hash = createHash("sha256").update(source).digest("hex").slice(0, 12);
    const binDir = join(dir, "bin");
    const bin = join(binDir, `apple-stt-${hash}`);
    if (existsSync(bin)) return bin;
    mkdirSync(binDir, { recursive: true, mode: 0o700 });
    const tmp = `${bin}.${process.pid}.tmp`;
    try {
      await run("xcrun", ["swiftc", "-parse-as-library", "-O", SWIFT_SOURCE, "-o", tmp], { timeout: 180_000 });
    } catch (e: any) {
      throw new Error(
        `could not build the on-device recogniser (needs macOS 26 and the Xcode command line tools: xcode-select --install): ${String(e?.stderr || e?.message || e).trim().slice(0, 300)}`,
      );
    }
    renameSync(tmp, bin);
    return bin;
  })();
  appleBuild.catch(() => {
    appleBuild = undefined;
  });
  return appleBuild;
}

/** The helper takes a full locale tag; an empty language means the system locale. */
export function appleLocale(language: string): string | undefined {
  const l = language.trim();
  if (!l) return undefined;
  if (l.includes("-") || l.includes("_")) return l;
  if (l.toLowerCase() === "en") return "en-US";
  return l;
}

let prewarmed = false;

/** Builds the helper and installs its speech model in the background, once per process. */
export function prewarmApple(cfg: Config): void {
  if (prewarmed) return;
  prewarmed = true;
  const locale = appleLocale(cfg.language);
  appleHelper()
    .then((bin) => {
      const child = spawn(bin, ["check", ...(locale ? ["--locale", locale] : [])], { stdio: "ignore", detached: true });
      child.on("error", () => {});
      child.unref();
    })
    .catch(() => {});
}

/** The `error` field of the helper's last JSON line, when its stdout has one. */
function errorFromStdout(stdout: unknown): string | undefined {
  try {
    const out = JSON.parse(String(stdout ?? "").trim().split("\n").pop() || "{}");
    return out?.error ? String(out.error) : undefined;
  } catch {
    return undefined;
  }
}

/** Transcribes a WAV through the Swift helper. */
export function createAppleTranscriber(cfg: Config): (wav: Buffer, signal?: AbortSignal) => Promise<string> {
  return async (wav: Buffer, signal?: AbortSignal): Promise<string> => {
    const bin = await appleHelper();
    const dir = await mkdtemp(join(tmpdir(), "pi-dictate-apple-"));
    try {
      const path = join(dir, "audio.wav");
      await writeFile(path, wav, { mode: 0o600 });
      const args = ["file", path];
      if (cfg.vocabulary.length) args.push("--words", cfg.vocabulary.join("\n"));
      const locale = appleLocale(cfg.language);
      if (locale) args.push("--locale", locale);
      let stdout: string;
      try {
        stdout = (await run(bin, args, { timeout: cfg.timeoutSec * 1000, signal })).stdout;
      } catch (e: any) {
        throw new Error(errorFromStdout(e?.stdout) || e?.message || String(e));
      }
      const out = JSON.parse(stdout.trim().split("\n").pop() || "{}");
      if (out.error) throw new Error(String(out.error));
      const text = String(out?.text ?? "");
      return applyReplacements(cfg.removeFillers ? removeFillers(text) : text, cfg.replacements ?? []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
}
