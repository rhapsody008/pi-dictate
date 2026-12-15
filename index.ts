// pi-dictate: push-to-talk dictation for pi. A shortcut (ctrl+shift+m or alt+m by default) or /dictate starts and
// stops the microphone; the audio is cut at pauses, sent to an OpenAI-compatible STT endpoint and the
// transcript is inserted at the cursor in the editor. Nothing is ever sent to the agent: the text only
// goes into the editor, for the user to edit and submit.
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { appleUnavailable, createAppleTranscriber, prewarmApple } from "./src/apple.ts";
import { type Config, configPath, configProblems, loadConfig } from "./src/config.ts";
import { probeEndpoint, type Transcriber, withFallback } from "./src/fallback.ts";
import { insertDictation } from "./src/insert.ts";
import { findFfmpeg, MIC_RATE, type Mic, micDevice, SILENT_PEAK, silenceAdvice, startMic } from "./src/mic.ts";
import {
  clock,
  gapMarker,
  peakOf,
  piecewiseLive,
  type PiecewiseLive,
  type PiecewiseResult,
  transcribeAll,
} from "./src/piecewise.ts";
import { createTranscriber } from "./src/stt.ts";
import {
  countRecordings,
  type Kept,
  latestRecordings,
  parseKept,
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

/** Said once per process: the on-device fallback is configured but this machine cannot run it. */
let fallbackWarned = false;

export default function (pi: ExtensionAPI): void {
  let shortcuts: string[] = ["ctrl+shift+m", "alt+m"];
  let retryKeys: string[] = ["ctrl+shift+r"];
  try {
    const loaded = loadConfig();
    shortcuts = loaded.shortcuts;
    retryKeys = loaded.retryShortcuts;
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

  /**
   * The transcriber for one transcription: the endpoint, the endpoint with the on-device fallback, or
   * (no baseUrl configured and apple allowed) on-device only. Undefined when Apple-only cannot run here.
   */
  async function makeTranscriber(ctx: ExtensionContext, cfg: Config): Promise<Transcriber | undefined> {
    if (!cfg.baseUrl) {
      const unavailable = await appleUnavailable();
      if (unavailable) {
        ctx.ui.notify(`pi-dictate: on-device recognition is not available: ${unavailable}`, "error");
        return undefined;
      }
      prewarmApple(cfg);
      return createAppleTranscriber(cfg);
    }
    const remote = createTranscriber(cfg, { onWarn: (m) => ctx.ui.notify(m, "warning") });
    if (cfg.fallback !== "apple") return remote;
    const unavailable = await appleUnavailable();
    if (unavailable) {
      if (!fallbackWarned) {
        fallbackWarned = true;
        ctx.ui.notify(`pi-dictate: the on-device fallback is off: ${unavailable}`, "warning");
      }
      return remote;
    }
    prewarmApple(cfg);
    return withFallback(remote, createAppleTranscriber(cfg), {
      down: probeEndpoint(cfg),
      onFallback: (reason) =>
        ctx.ui.notify(`pi-dictate: ${reason}; using on-device recognition for this dictation`, "warning"),
    });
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
      const transcribe = await makeTranscriber(ctx, cfg);
      if (!transcribe) return;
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
      live.onGap = (gap) => {
        finals.push(gapMarker(gap.startMs, gap.endMs));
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
      const kept = parseKept(saveRecording(pcm, MIC_RATE));
      ctx.ui.setStatus(KEY, ctx.ui.theme.fg("dim", "transcribing..."));
      let res: PiecewiseResult;
      try {
        res = await r.live.end();
      } catch (e) {
        ctx.ui.notify(
          `pi-dictate: transcription failed (${errText(e)}). Recording kept at ${kept.path}. Run /dictate retry`,
          "error",
        );
        return;
      }
      settle(ctx, kept, res);
      if (!res.gaps.length && !res.text) ctx.ui.notify("pi-dictate: No speech recognised", "warning");
    } catch (e) {
      ctx.ui.notify("pi-dictate: " + errText(e), "error");
    } finally {
      busy = false;
      clearUi(ctx);
    }
  }

  /** Puts a span's text back where its marker stands in the editor, else inserts it at the cursor. */
  function place(ctx: ExtensionContext, kept: Kept, text: string): void {
    if (kept.startMs !== undefined && kept.endMs !== undefined) {
      const marker = gapMarker(kept.startMs, kept.endMs);
      const editor = ctx.ui.getEditorText();
      const at = editor.indexOf(marker);
      if (at >= 0 && !/\[paste #/.test(editor)) {
        ctx.ui.setEditorText(editor.slice(0, at) + text + editor.slice(at + marker.length));
        return;
      }
      insertDictation(ctx.ui, text);
      ctx.ui.notify(
        `pi-dictate: inserted at the cursor: it belongs at ${clock(kept.startMs)}-${clock(kept.endMs)} of the dictation`,
        "info",
      );
      return;
    }
    insertDictation(ctx.ui, text);
  }

  /**
   * Ends one transcription: all text in, the failed spans kept (their markers already in the editor),
   * or the recording kept as it is when nothing at all came back.
   */
  function settle(ctx: ExtensionContext, kept: Kept, res: PiecewiseResult): void {
    if (!res.gaps.length) {
      if (res.text) place(ctx, kept, res.text);
      removeRecording(kept.path);
      return;
    }
    if (res.transcribed === 0) {
      ctx.ui.notify(
        `pi-dictate: transcription failed (${res.gaps[0]!.error}). Recording kept at ${kept.path}. Run /dictate retry`,
        "error",
      );
      return;
    }
    for (const gap of res.gaps)
      saveRecording(gap.pcm, MIC_RATE, { stamp: kept.stamp, startMs: gap.startMs, endMs: gap.endMs });
    removeRecording(kept.path);
    place(ctx, kept, res.text);
    const ranges = res.gaps.map((g) => `${clock(g.startMs)}-${clock(g.endMs)}`).join(", ");
    ctx.ui.notify(
      `pi-dictate: ${res.gaps.length} piece(s) not transcribed (${ranges}). Run /dictate retry to fill them`,
      "warning",
    );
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
    const kept = latestRecordings();
    if (!kept.length) {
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
      const transcribe = await makeTranscriber(ctx, cfg);
      if (!transcribe) return;
      for (const k of kept) {
        const res = await transcribeAll(readRecordingPcm(k.path), MIC_RATE, transcribe, {
          minMs: cfg.pieceMinSec * 1000,
          maxMs: cfg.pieceMaxSec * 1000,
          offsetMs: k.startMs ?? 0,
        });
        settle(ctx, k, res);
      }
    } catch (e) {
      ctx.ui.notify(
        `pi-dictate: transcription failed (${errText(e)}). Recording kept at ${kept[0]!.path}. Run /dictate retry`,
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
    const fallbackOff = cfg.fallback === "apple" ? await appleUnavailable() : undefined;
    ctx.ui.notify(
      `pi-dictate: engine=${cfg.baseUrl ? "remote" : "apple-only"} baseUrl=${cfg.baseUrl || "(none)"} model=${
        cfg.model || "(none)"
      } language=${
        cfg.language || "(auto)"
      } key=${cfg.apiKeyEnv || "(none)"} (${key}) shortcut=${shortcuts.join(",") || "(none)"} retry=${
        retryKeys.join(",") || "(none)"
      } replacements=${
        cfg.replacements.length
      } removeFillers=${cfg.removeFillers} vocab=${cfg.vocabulary.length} fallback=${cfg.fallback}${
        fallbackOff ? ` (${fallbackOff})` : ""
      } ffmpeg=${ff ?? "missing"} kept=${countRecordings()}`,
      "info",
    );
  }

  for (const s of shortcuts) {
    pi.registerShortcut(s as any, {
      description: "Dictation: start or stop recording",
      handler: (ctx) => toggle(ctx),
    });
  }

  for (const s of retryKeys) {
    pi.registerShortcut(s as any, {
      description: "Dictation: retry the untranscribed pieces",
      handler: (ctx) => {
        if (ctx.mode !== "tui") {
          ctx.ui.notify("pi-dictate needs the interactive terminal", "warning");
          return;
        }
        return retry(ctx);
      },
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
