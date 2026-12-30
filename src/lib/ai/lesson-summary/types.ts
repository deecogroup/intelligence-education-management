// The AI that writes a parent-friendly summary of a lesson (issue #138, ADR 0031 §3): the only place a teacher's
// text goes to an AI provider. No provider is chosen, so only a fake implements it. Pure: no I/O, no "server-only".
//
// What a provider may receive is exactly LessonSummaryInput: no name, id, date, score, link or part not covered.
import { z } from "zod";

/** Milliseconds a provider has to answer; the browser gives up at 10 s (AC1). */
export const LESSON_SUMMARY_TIMEOUT_MS = 9_000;
/** Longest answer taken; a longer one is an error, never cut off. */
export const LESSON_SUMMARY_MAX_LENGTH = 1000;

/** Exactly these six keys are sent, nothing else (ADR 0031 §3). */
export const LESSON_SUMMARY_INPUT_KEYS = ["topic", "vocabulary", "grammar", "skills", "coverage", "note"] as const;

export type LessonSummaryInput = {
  topic: string;
  /** Only parts that were covered; null for a part not covered or empty. */
  vocabulary: string | null;
  grammar: string | null;
  skills: string | null;
  coverage: "full" | "partial";
  /** The teacher's note. */
  note: string | null;
};

/** What a provider must answer. Untrusted: the teacher's text can try to steer it, so it is parsed strictly. */
export const lessonSummaryOutputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(LESSON_SUMMARY_MAX_LENGTH),
});

/** Implemented per provider. May throw; may answer anything. Must stop when `signal` aborts. Never logs its input. */
export interface LessonSummaryProvider {
  readonly name: "fake";
  summarize(input: LessonSummaryInput, signal: AbortSignal): Promise<unknown>;
}

export type LessonSummaryResult = { ok: true; summary: string } | { ok: false; error: "ai_timeout" | "ai_error" };
