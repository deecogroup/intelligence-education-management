// One AI call, made safe (ADR 0030 §3): 10 seconds, no second try, a strict answer, a child only from the list
// that was sent. The input and the answer are never logged.
import { callWithTimeout } from "../call";
import { ABSENCE_AI_TIMEOUT_MS, absenceAiOutputSchema, type ReadAbsenceText } from "./types";

export const readAbsenceText: ReadAbsenceText = async (provider, input) => {
  const called = await callWithTimeout(ABSENCE_AI_TIMEOUT_MS, (signal) => provider.extract(input, signal));
  if (!called.ok) return called;
  const parsed = absenceAiOutputSchema.safeParse(called.raw);
  if (!parsed.success) return { ok: false, error: "ai_error" };
  const ref = parsed.data.childRef?.value;
  if (ref !== undefined && !input.children.some((c) => c.ref === ref)) return { ok: false, error: "ai_error" };
  return { ok: true, output: parsed.data };
};
