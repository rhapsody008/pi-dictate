// OpenAI-compatible speech-to-text client: POST <baseUrl>/audio/transcriptions.
//
// Adapted from pi-speech 0.1.0 (https://github.com/jkeskikangas/pi-mobile/tree/main/packages/pi-speech),
// (c) Jarno Keskikangas, MIT. See THIRD_PARTY_NOTICES.md.

import type { Config } from "./config.ts";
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
    if (!res.ok) throw new Error(`STT HTTP ${res.status}: ${errorText(raw)}`);

    let body: any = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    const text = String(body?.text ?? "").trim();
    // On near-silent audio the recogniser can return its prompt as the transcript; that is no speech.
    if (text.includes(PROMPT_PREFIX)) return "";
    return applyReplacements(text, cfg.replacements ?? []);
  };
}

/** error.message / message / detail from an error body, else the raw text, at most 200 chars. */
function errorText(raw: string): string {
  let detail: string | undefined;
  try {
    const body: any = JSON.parse(raw);
    detail = body?.error?.message ?? body?.message ?? body?.detail;
  } catch {
    detail = undefined;
  }
  return String(detail ?? raw ?? "").trim().slice(0, 200);
}
