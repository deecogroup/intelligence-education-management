import type { SummaryOutcome } from "./summary-client";

// The rules for the summary draft next to the teacher note (#699), kept apart from the screen so they can be tested.

export type SummaryPhase =
  | { status: "idle" }
  | { status: "writing" }
  | { status: "error"; kind: "unavailable" | "off" | "topic" };

/** `original` is what the machine wrote: a text that differs from it was edited by the teacher. */
export type SummaryDraft = { text: string; original: string; namesRemoved: boolean };

/** Tapping "Viết tóm tắt" asks first only when the open draft was edited; an untouched one is replaced silently. */
export function needsReplaceConfirm(draft: SummaryDraft | null): boolean {
  return draft !== null && draft.text !== draft.original;
}

/** A new draft replaces the old one only when it arrives; a failed call keeps the old draft and shows the error. */
export function applyOutcome(
  draft: SummaryDraft | null,
  out: SummaryOutcome,
): { draft: SummaryDraft | null; phase: SummaryPhase } {
  if (out.kind === "draft")
    return {
      draft: { text: out.summary, original: out.summary, namesRemoved: out.namesRemoved },
      phase: { status: "idle" },
    };
  return { draft, phase: { status: "error", kind: out.kind === "off" ? "off" : "unavailable" } };
}
