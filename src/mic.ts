// Microphone capture for the terminal through ffmpeg: 16 kHz mono s16le PCM.
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

import { type ChildProcess, execFile, spawn } from "node:child_process";

export const MIC_RATE = 16000;

let ffmpegPath: string | null | undefined;

/** The ffmpeg binary to use, or null when there is none (cached). */
export async function findFfmpeg(): Promise<string | null> {
  if (ffmpegPath !== undefined) return ffmpegPath;
  for (const p of [
    process.env.PI_DICTATE_FFMPEG,
    "ffmpeg",
    "/opt/homebrew/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "/usr/bin/ffmpeg",
  ]) {
    if (!p) continue;
    try {
      await new Promise<void>((resolve, reject) =>
        execFile(p, ["-version"], { timeout: 4000 }, (e) => (e ? reject(e) : resolve())),
      );
      return (ffmpegPath = p);
    } catch {}
  }
  return (ffmpegPath = null);
}

/** PI_DICTATE_MIC picks a device, or `file:<path>` plays a recording (demos, tests). */
export function micDevice(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.PI_DICTATE_MIC || undefined;
}

/** ffmpeg input arguments for the microphone (or the `file:` playback). */
export function micInputArgs(platform = process.platform, device = micDevice()): string[] {
  if (device?.startsWith("file:")) return ["-re", "-i", device.slice(5)];
  if (platform === "darwin") return ["-f", "avfoundation", "-i", `:${device ?? "default"}`];
  if (platform === "win32") return ["-f", "dshow", "-i", `audio=${device ?? "default"}`];
  return ["-f", "pulse", "-i", device ?? "default"];
}

/** Below this peak (about -60 dBFS) a recording is the silence of a blocked, muted or virtual input, not a quiet room. */
export const SILENT_PEAK = 0.001;

/** What to tell the user when the microphone delivered only silence for the whole dictation. */
export function silenceAdvice(device?: string, platform = process.platform, env = process.env): string {
  const app = env.TERM_PROGRAM ? env.TERM_PROGRAM.replace(/\.app$/, "") : "your terminal";
  const from = device ? ` from ${device}` : "";
  if (platform === "darwin")
    return `The microphone sent only silence${from}. Most likely ${app} isn't allowed to use it: System Settings > Privacy & Security > Microphone, turn on ${app}, then restart it. Otherwise pick a real input in System Settings > Sound > Input (virtual devices like "Microsoft Teams Audio" stay silent), or set PI_DICTATE_MIC.`;
  return `The microphone sent only silence${from}. Check that it isn't muted and that the right input is the default, or set PI_DICTATE_MIC.`;
}

export interface Mic {
  stop(): void;
  readonly startedAt: number;
}

/**
 * Starts capturing. `onData` gets PCM chunks; `onError` fires once if ffmpeg fails or the input is
 * unavailable. With `onEnd`, a `file:` input that plays to its end calls it instead of `onError`.
 */
export async function startMic(
  onData: (pcm: Buffer) => void,
  onError: (message: string) => void,
  opts: { onEnd?: () => void } = {},
): Promise<Mic> {
  const ff = await findFfmpeg();
  if (!ff) throw new Error("pi-dictate needs ffmpeg for the microphone (brew install ffmpeg)");
  const device = micDevice();
  const child: ChildProcess = spawn(
    ff,
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      ...micInputArgs(process.platform, device),
      "-ac",
      "1",
      "-ar",
      String(MIC_RATE),
      "-f",
      "s16le",
      "-",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  let stopped = false;
  let got = false;

  child.stdout!.on("data", (b: Buffer) => {
    got = true;
    onData(b);
  });
  child.stderr!.on("data", (b: Buffer) => {
    stderr += b.toString();
  });
  child.on("error", (e) => onError(`microphone: ${e.message}`));
  child.on("close", (code) => {
    if (stopped) return;
    if (code === 0 && opts.onEnd && device?.startsWith("file:")) return opts.onEnd();
    const hint =
      process.platform === "darwin" && !got
        ? " (allow microphone access for your terminal in System Settings > Privacy & Security > Microphone)"
        : "";
    onError(`microphone stopped (${code}): ${stderr.trim().split("\n").pop() || "no audio"}${hint}`);
  });

  return {
    startedAt: Date.now(),
    stop() {
      stopped = true;
      child.kill("SIGINT");
      setTimeout(() => child.kill("SIGKILL"), 1000).unref();
    },
  };
}
