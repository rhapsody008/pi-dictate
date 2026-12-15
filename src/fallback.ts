// Falls back to on-device recognition when the configured STT endpoint is down: one probe at the
// start, then per piece one retry before the fallback takes over for the rest of the dictation.

import type { Config } from "./config.ts";

export type Transcriber = (wav: Buffer, signal?: AbortSignal) => Promise<string>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Wraps a primary transcriber with a fallback. The `down` probe runs once, on the first piece: a
 * reason there means the fallback is used straight away. Otherwise the primary is tried twice (with
 * retryDelayMs between), and after that the fallback is used for this and every later piece.
 * `onFallback` fires once with the reason. A fallback that fails too throws both messages.
 */
export function withFallback(
  primary: Transcriber,
  fallback: Transcriber,
  opts: { down?: Promise<string | undefined>; retryDelayMs?: number; onFallback?: (reason: string) => void } = {},
): Transcriber {
  const retryDelayMs = opts.retryDelayMs ?? 1000;
  let probed = false;
  /** Why the fallback is in use, once it is. */
  let reason: string | undefined;
  let notified = false;

  const viaFallback = async (wav: Buffer, signal?: AbortSignal): Promise<string> => {
    if (!notified) {
      notified = true;
      opts.onFallback?.(reason ?? "the STT endpoint is not answering");
    }
    try {
      return await fallback(wav, signal);
    } catch (e) {
      throw new Error(`${reason}; on-device fallback failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return async (wav: Buffer, signal?: AbortSignal): Promise<string> => {
    if (!probed) {
      probed = true;
      const down = await (opts.down ?? Promise.resolve(undefined)).catch(() => undefined);
      if (down) reason = down;
    }
    if (reason) {
      if (signal?.aborted) throw new Error("cancelled");
      return viaFallback(wav, signal);
    }
    try {
      return await primary(wav, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
    }
    await sleep(retryDelayMs);
    if (signal?.aborted) throw new Error("cancelled");
    try {
      return await primary(wav, signal);
    } catch (e) {
      if (signal?.aborted) throw e;
      reason = e instanceof Error ? e.message : String(e);
      return viaFallback(wav, signal);
    }
  };
}

/** Why the STT endpoint cannot be used, or undefined when it answers (anything below HTTP 500). */
export async function probeEndpoint(
  cfg: Config,
  deps: { fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<string | undefined> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const env = deps.env ?? process.env;
  const key = cfg.apiKeyEnv ? env[cfg.apiKeyEnv] : undefined;
  const headers: Record<string, string> = {};
  if (key) headers.authorization = `Bearer ${key}`;
  try {
    const res = await fetchImpl(`${cfg.baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(deps.timeoutMs ?? 3000),
    });
    return res.status >= 500 ? `endpoint answered HTTP ${res.status}` : undefined;
  } catch (e) {
    return `endpoint unreachable (${e instanceof Error ? e.message : String(e)})`;
  }
}
