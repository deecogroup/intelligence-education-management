// Browser side of the AI lesson summary (issue #138, ADR 0031 section 4): one POST, ten seconds, no second try.
// Saves nothing; the answer is shown as plain text in an editable box.

/** The client gives up after this long (the server gives the provider 9 s). */
export const SUMMARY_CLIENT_LIMIT_MS = 10_000;

export type SummaryRequest = {
  topic: string;
  content: { vocabulary: string; grammar: string; skills: string };
  coverage: "full" | "partial";
  notCovered: string[];
  teacherNote: string;
};

export type SummaryOutcome =
  | { kind: "draft"; summary: string; namesRemoved: boolean }
  /** The center switched it off while the form was open. */
  | { kind: "off" }
  /** Anything else: time limit, network, provider, wrong answer. The report stays savable. */
  | { kind: "unavailable" }
  /** The teacher left or discarded: nothing to show. */
  | { kind: "cancelled" };

export async function requestLessonSummary(
  sessionId: string,
  body: SummaryRequest,
  cancel: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  limitMs = SUMMARY_CLIENT_LIMIT_MS,
): Promise<SummaryOutcome> {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(limitMs)]);
  try {
    const res = await fetchImpl(`/api/lesson-reports/${encodeURIComponent(sessionId)}/summary`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    const json: unknown = await res.json().catch(() => null);
    const data = (json ?? {}) as { summary?: unknown; namesRemoved?: unknown; error?: { code?: unknown } };
    if (!res.ok) return data.error?.code === "lesson_summary.off" ? { kind: "off" } : { kind: "unavailable" };
    if (typeof data.summary !== "string" || data.summary.trim() === "") return { kind: "unavailable" };
    return { kind: "draft", summary: data.summary, namesRemoved: data.namesRemoved === true };
  } catch {
    // Cancelled by the teacher (not the time limit): say nothing.
    return cancel.aborted ? { kind: "cancelled" } : { kind: "unavailable" };
  }
}
