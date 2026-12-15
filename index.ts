// pi-dictate: push-to-talk dictation for pi. A shortcut (ctrl+shift+m by default) or /dictate starts and
// stops the microphone; the audio is cut at pauses, sent to an OpenAI-compatible STT endpoint and the
// transcript is inserted at the cursor in the editor. Nothing is ever sent to the agent: the text only
// goes into the editor, for the user to edit and submit.
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { configPath, configProblems, loadConfig } from "./src/config.ts";
import { insertDictation } from "./src/insert.ts";
import { findFfmpeg, MIC_RATE, type Mic, micDevice, SILENT_PEAK, silenceAdvice, startMic } from "./src/mic.ts";
import { peakOf, piecewiseLive, type PiecewiseLive, transcribeAll } from "./src/piecewise.ts";
import { createTranscriber } from "./src/stt.ts";
import {
  countRecordings,
  latestRecording,
  pruneRecordings,
  readRecordingPcm,
  removeRecording,
  saveRecording,
} from "./src/recordings.ts";

/** Status bar key and widget key are the same. */
const KEY = "pi-dictate";
const USAGE = "usage: /dictate [cancel | retry | status]";

interface Recording {
  mic?: Mic;
  live: PiecewiseLive;
  chunks: Buffer[];
  finals: string[];
  peak: number;
  startedAt: number;
  timer?: NodeJS.Timeout;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export default function (pi: ExtensionAPI): void {
  let shortcuts: string[] = ["ctrl+shift+m"];
  try {
    shortcuts = loadConfig().shortcuts;
  } catch {
    // a broken config must not stop the extension from loading; /dictate and start report it
  }

  let rec: Recording | undefined;
  let starting = false;
  let busy = false;

  const clearUi = (ctx: ExtensionContext): void => {
    ctx.ui.setStatus(KEY, undefined);
    ctx.ui.setWidget(KEY, undefined);
  };

  /** Redraws the status line and the widget (the last 200 characters are everything transcribed so far). */
  function render(ctx: ExtensionContext): void {
    if (!rec) return;
    const secs = Math.max(0, Math.floor((Date.now() - rec.startedAt) / 1000));
    const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
    ctx.ui.setStatus(KEY, ctx.ui.theme.fg("error", `● REC ${clock}`));
    const tail = rec.finals.join(" ");
    const stopHint = shortcuts.length ? shortcuts[0] + " or /dictate" : "/dictate";
    ctx.ui.setWidget(KEY, [
      ctx.ui.theme.fg("dim", `Recording - ${stopHint} stops, /dictate cancel discards`),
      ...(tail ? [tail.slice(-200)] : []),
    ]);
  }

  async function start(ctx: ExtensionContext): Promise<void> {
    starting = true;
    try {
      const cfg = loadConfig();
      const problems = configProblems(cfg);
      if (problems.length) {
        ctx.ui.notify(`pi-dictate: ${problems.join("; ")} (config: ${configPath()})`, "error");
        return;
      }
      pruneRecordings();
      const transcribe = createTranscriber(cfg, { onWarn: (m) => ctx.ui.notify(m, "warning") });
      const live = piecewiseLive(transcribe, MIC_RATE, {
        minMs: cfg.pieceMinSec * 1000,
        maxMs: cfg.pieceMaxSec * 1000,
      });
      const chunks: Buffer[] = [];
      const finals: string[] = [];
      const r: Recording = { live, chunks, finals, peak: 0, startedAt: Date.now() };
      live.onFinal = (segment) => {
        finals.push(segment);
        render(ctx);
      };
      r.mic = await startMic(
        (pcm) => {
          chunks.push(pcm);
          r.peak = Math.max(r.peak, peakOf(pcm));
          live.write(pcm);
        },
        (message) => {
          ctx.ui.notify("pi-dictate: " + message, "error");
          if (chunks.length && rec === r) void finish(ctx);
          else {
            live.cancel();
            clearUi(ctx);
          }
        },
      );
      r.startedAt = r.mic.startedAt;
      r.timer = setInterval(() => {
        if (!rec) return;
        render(ctx);
        if (Date.now() - r.startedAt >= cfg.maxMinutes * 60_000) void finish(ctx);
      }, 1000);
      r.timer.unref?.();
      rec = r;
    } catch (e) {
      ctx.ui.notify("pi-dictate: " + errText(e), "error");
      clearUi(ctx);
    } finally {
      starting = false;
    }
  }

  async function finish(ctx: ExtensionContext): Promise<void> {
    const r = rec;
    if (!r) return;
    rec = undefined;
    busy = true;
    clearInterval(r.timer);
    r.mic?.stop();
    const pcm = Buffer.concat(r.chunks);
    try {
      if (!pcm.length || r.peak < SILENT_PEAK) {
        r.live.cancel();
        ctx.ui.notify(silenceAdvice(micDevice()), "warning");
        return;
      }
      // Keep the audio before waiting on the network: a failed transcription can be retried.
      const path = saveRecording(pcm, MIC_RATE);
      ctx.ui.setStatus(KEY, ctx.ui.theme.fg("dim", "transcribing..."));
      let text: string;
      try {
        text = (await r.live.end()).text.trim();
      } catch (e) {
        ctx.ui.notify(
          `pi-dictate: transcription failed (${errText(e)}). Recording kept at ${path}. Run /dictate retry`,
          "error",
        );
        return;
      }
      if (text) {
        insertDictation(ctx.ui, text);
        removeRecording(path);
      } else {
        removeRecording(path);
        ctx.ui.notify("pi-dictate: No speech recognised", "warning");
      }
    } catch (e) {
      ctx.ui.notify("pi-dictate: " + errText(e), "error");
    } finally {
      busy = false;
      clearUi(ctx);
    }
  }

  async function toggle(ctx: ExtensionContext): Promise<void> {
    if (ctx.mode !== "tui") {
      ctx.ui.notify("pi-dictate needs the interactive terminal", "warning");
      return;
    }
    if (starting || busy) {
      ctx.ui.notify("pi-dictate: busy, try again in a moment", "info");
      return;
    }
    if (rec) await finish(ctx);
    else await start(ctx);
  }

  function cancel(ctx: ExtensionContext): void {
    const r = rec;
    if (!r) {
      ctx.ui.notify("pi-dictate: nothing is recording", "info");
      return;
    }
    rec = undefined;
    clearInterval(r.timer);
    r.mic?.stop();
    r.live.cancel();
    clearUi(ctx);
    ctx.ui.notify("pi-dictate: recording discarded", "info");
  }

  async function retry(ctx: ExtensionContext): Promise<void> {
    if (starting || busy) {
      ctx.ui.notify("pi-dictate: busy, try again in a moment", "info");
      return;
    }
    const path = latestRecording();
    if (!path) {
      ctx.ui.notify("pi-dictate: no kept recording to retry", "info");
      return;
    }
    const cfg = loadConfig();
    const problems = configProblems(cfg);
    if (problems.length) {
      ctx.ui.notify(`pi-dictate: ${problems.join("; ")} (config: ${configPath()})`, "error");
      return;
    }
    busy = true;
    ctx.ui.setStatus(KEY, ctx.ui.theme.fg("dim", "transcribing..."));
    try {
      const transcribe = createTranscriber(cfg, { onWarn: (m) => ctx.ui.notify(m, "warning") });
      const text = (
        await transcribeAll(readRecordingPcm(path), MIC_RATE, transcribe, {
          minMs: cfg.pieceMinSec * 1000,
          maxMs: cfg.pieceMaxSec * 1000,
        })
      ).trim();
      if (text) {
        insertDictation(ctx.ui, text);
        removeRecording(path);
      } else {
        ctx.ui.notify("pi-dictate: No speech recognised", "warning");
      }
    } catch (e) {
      ctx.ui.notify(
        `pi-dictate: transcription failed (${errText(e)}). Recording kept at ${path}. Run /dictate retry`,
        "error",
      );
    } finally {
      busy = false;
      clearUi(ctx);
    }
  }

  async function status(ctx: ExtensionContext): Promise<void> {
    const cfg = loadConfig();
    const key = cfg.apiKeyEnv ? (process.env[cfg.apiKeyEnv] ? "set" : "not set") : "none";
    const ff = await findFfmpeg();
    ctx.ui.notify(
      `pi-dictate: baseUrl=${cfg.baseUrl || "(none)"} model=${cfg.model || "(none)"} language=${
        cfg.language || "(auto)"
      } key=${cfg.apiKeyEnv || "(none)"} (${key}) shortcut=${shortcuts.join(",") || "(none)"} replacements=${
        cfg.replacements.length
      } vocab=${cfg.vocabulary.length} ffmpeg=${ff ?? "missing"} kept=${countRecordings()}`,
      "info",
    );
  }

  for (const s of shortcuts) {
    pi.registerShortcut(s as any, {
      description: "Dictation: start or stop recording",
      handler: (ctx) => toggle(ctx),
    });
  }

  pi.registerCommand("dictate", {
    description: "Voice dictation into the editor, inserted at the cursor. No argument starts or stops; cancel | retry | status",
    getArgumentCompletions: (prefix: string) =>
      ["cancel", "retry", "status"]
        .filter((s) => s.startsWith(prefix.trim()))
        .map((s) => ({ value: s, label: s })),
    handler: async (args: string, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("pi-dictate needs the interactive terminal", "warning");
        return;
      }
      const arg = args.trim();
      if (arg === "") await toggle(ctx);
      else if (arg === "cancel") cancel(ctx);
      else if (arg === "retry") await retry(ctx);
      else if (arg === "status") await status(ctx);
      else ctx.ui.notify(USAGE, "info");
    },
  });

  pi.on("session_shutdown", () => {
    const r = rec;
    rec = undefined;
    if (!r) return;
    clearInterval(r.timer);
    r.mic?.stop();
    const pcm = Buffer.concat(r.chunks);
    if (pcm.length && r.peak >= SILENT_PEAK) {
      try {
        saveRecording(pcm, MIC_RATE);
      } catch {
        // nothing more to do while shutting down
      }
    }
    r.live.cancel();
  });
}
