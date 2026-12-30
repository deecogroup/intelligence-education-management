// One AI call under a time limit (ADR 0030 §3, ADR 0031 §1): no second try, and nothing of the input or the
// provider's error is kept or rethrown. Shared by the features that call a provider; no "server-only", no I/O of its own.

const TIMED_OUT = Symbol("timed out");

export type TimedCall = { ok: true; raw: unknown } | { ok: false; error: "ai_timeout" | "ai_error" };

/**
 * Runs `call(signal)` for at most `timeoutMs`; the signal aborts at the limit. Never throws: a timeout is `ai_timeout`,
 * a rejection `ai_error` (a provider's error may repeat the text, so it is dropped). Parsing the answer is the caller's.
 */
export async function callWithTimeout(
  timeoutMs: number,
  call: (signal: AbortSignal) => Promise<unknown>,
  outer?: AbortSignal,
): Promise<TimedCall> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (outer?.aborted) return { ok: false, error: "ai_error" };
  let onOuter: (() => void) | undefined;
  // The caller gave up (the form was left): stop at once, even when the provider ignores the signal.
  const given = new Promise<typeof TIMED_OUT>((resolve) => {
    onOuter = () => {
      resolve(TIMED_OUT);
      controller.abort();
    };
    outer?.addEventListener("abort", onOuter, { once: true });
  });
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      // Settle first: aborting may make the provider reject, which must not turn a timeout into an error.
      resolve(TIMED_OUT);
      controller.abort();
    }, timeoutMs);
  });
  try {
    const raw = await Promise.race([call(controller.signal), timeout, given]);
    return raw === TIMED_OUT ? { ok: false, error: "ai_timeout" } : { ok: true, raw };
  } catch {
    return { ok: false, error: "ai_error" };
  } finally {
    clearTimeout(timer);
    if (onOuter) outer?.removeEventListener("abort", onOuter);
  }
}
