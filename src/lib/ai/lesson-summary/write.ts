// One AI call, made safe (ADR 0031 §4): 9 seconds, no second try, a strict answer of 1 to 1000 characters, then
// redactForAi once more. A longer or empty answer is an error, never cut off. Neither input nor answer is logged.
import { callWithTimeout } from "../call";
import { redactForAi } from "../redact";
import {
  LESSON_SUMMARY_MAX_LENGTH,
  LESSON_SUMMARY_TIMEOUT_MS,
  lessonSummaryOutputSchema,
  type LessonSummaryInput,
  type LessonSummaryProvider,
  type LessonSummaryResult,
} from "./types";

/** `writeLessonSummary(provider, input, signal)`: the timeout, the strict parse, the filter. Never throws. */
export async function writeLessonSummary(
  provider: LessonSummaryProvider,
  input: LessonSummaryInput,
  signal?: AbortSignal,
): Promise<LessonSummaryResult> {
  const called = await callWithTimeout(LESSON_SUMMARY_TIMEOUT_MS, (s) => provider.summarize(input, s), signal);
  if (!called.ok) return called;
  const parsed = lessonSummaryOutputSchema.safeParse(called.raw);
  if (!parsed.success) return { ok: false, error: "ai_error" };
  const summary = redactForAi(parsed.data.summary);
  if (summary === "" || summary.length > LESSON_SUMMARY_MAX_LENGTH) return { ok: false, error: "ai_error" };
  return { ok: true, summary };
}
