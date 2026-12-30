// One AI call, made safe (ADR 0030 §3): 10 seconds, no second try, a strict answer, a child only from the list
// that was sent. The input and the answer are never logged.
import { ABSENCE_AI_TIMEOUT_MS, absenceAiOutputSchema, type ReadAbsenceText } from "./types";

const TIMED_OUT = Symbol("timed out");

export const readAbsenceText: ReadAbsenceText = async (provider, input) => {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      // Settle first: aborting may make the provider reject, which must not turn a timeout into an error.
      resolve(TIMED_OUT);
      controller.abort();
    }, ABSENCE_AI_TIMEOUT_MS);
  });
  try {
    const raw = await Promise.race([provider.extract(input, controller.signal), timeout]);
    if (raw === TIMED_OUT) return { ok: false, error: "ai_timeout" };
    const parsed = absenceAiOutputSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: "ai_error" };
    const ref = parsed.data.childRef?.value;
    if (ref !== undefined && !input.children.some((c) => c.ref === ref)) return { ok: false, error: "ai_error" };
    return { ok: true, output: parsed.data };
  } catch {
    // A provider's error may repeat the text: neither kept nor rethrown.
    return { ok: false, error: "ai_error" };
  } finally {
    clearTimeout(timer);
  }
};
