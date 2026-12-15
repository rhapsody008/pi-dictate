// OpenAI-compatible speech-to-text client: POST <baseUrl>/audio/transcriptions.
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

import type { Config } from "./config.ts";
import { removeFillers } from "./fillers.ts";
import { applyReplacements } from "./replace.ts";

/** Prefix of the vocabulary prompt; also what a recogniser may echo back on near-silent audio. */
export const PROMPT_PREFIX = "Software development dictation. Names:";

export function buildPrompt(vocab: string[]): string {
  if (!vocab.length) return "";
  return `${PROMPT_PREFIX} ${vocab.slice(0, 80).join(", ")}`.slice(0, 2000);
}

export function createTranscriber(
  cfg: Config,
  deps: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; onWarn?: (m: string) => void } = {},
): (wav: Buffer, signal?: AbortSignal) => Promise<string> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const env = deps.env ?? process.env;
  let promptsOff = false;
  let warned = false;

  return async (wav: Buffer, signal?: AbortSignal): Promise<string> => {
    const key = cfg.apiKeyEnv ? env[cfg.apiKeyEnv] : undefined;
    if (cfg.apiKeyEnv && !key) throw new Error(`${cfg.apiKeyEnv} is not set (it must hold the STT endpoint's API key)`);

    const prompt = promptsOff ? "" : buildPrompt(cfg.vocabulary);
    const url = `${cfg.baseUrl}/audio/transcriptions`;
    const timeout = AbortSignal.timeout(cfg.timeoutSec * 1000);
    const signals = signal ? AbortSignal.any([signal, timeout]) : timeout;

    const post = (withPrompt: boolean) => {
      const fd = new FormData();
      fd.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav");
      fd.append("model", cfg.model);
      if (cfg.language) fd.append("language", cfg.language);
      if (withPrompt && prompt) fd.append("prompt", prompt);
      const headers: Record<string, string> = {};
      if (key) headers.authorization = `Bearer ${key}`;
      return fetchImpl(url, { method: "POST", headers, body: fd, signal: signals });
    };

    let res = await post(true);
    if ((res.status === 400 || res.status === 422) && prompt) {
      res = await post(false);
      if (res.ok) {
        promptsOff = true;
        if (!warned) {
          warned = true;
          deps.onWarn?.("the STT endpoint rejected `prompt`; vocabulary hints are off");
        }
      }
    }

    const raw = await res.text();
    if (!res.ok) throw new Error(`STT HTTP ${res.status}: ${httpDetail(res.status, raw, cfg.apiKeyEnv)}`);

    let body: any = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    const text = String(body?.text ?? "").trim();
    // On near-silent audio the recogniser can return its prompt as the transcript; that is no speech.
    if (text.includes(PROMPT_PREFIX)) return "";
    return applyReplacements(cfg.removeFillers ? removeFillers(text) : text, cfg.replacements ?? []);
  };
}

/** The server's own detail when it gave one, else a hint by status. Never the key. */
function httpDetail(status: number, raw: string, apiKeyEnv: string): string {
  const detail = errorText(raw);
  if (detail) return detail;
  if (status === 401 || status === 403)
    return `unauthorized: check the API key${apiKeyEnv ? ` in ${apiKeyEnv}` : ""}`;
  if (status === 404) return "not found: check baseUrl and model (or the endpoint is not deployed)";
  if (status === 413) return "audio piece too large for the server";
  if (status === 429) return "rate limited";
  if (status >= 500) return "server error";
  return "request failed";
}

/** error.message / message / detail from an error body, else the raw text; empty when the body has neither. */
function errorText(raw: string): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  try {
    const body: any = JSON.parse(text);
    const detail =
      body?.error?.message ?? body?.message ?? body?.detail ?? (typeof body?.error === "string" ? body.error : undefined);
    return String(detail ?? "").trim().slice(0, 200);
  } catch {
    return text.slice(0, 200);
  }
}
