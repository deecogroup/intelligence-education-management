import { describe, expect, it } from "vitest";
import { applyOutcome, needsReplaceConfirm, type SummaryDraft } from "./summary-draft";

const old: SummaryDraft = { text: "Bản cũ (mẫu)", original: "Bản cũ (mẫu)", namesRemoved: false };

describe("summary draft rules (#699)", () => {
  it("asks before replacing only when the teacher edited the draft", () => {
    expect(needsReplaceConfirm(null)).toBe(false);
    expect(needsReplaceConfirm(old)).toBe(false);
    expect(needsReplaceConfirm({ ...old, text: `${old.text} sửa` })).toBe(true);
    // Editing back to the original is untouched again.
    expect(needsReplaceConfirm({ ...old, text: old.original })).toBe(false);
  });

  it("a new draft replaces the old one and becomes the untouched original", () => {
    const r = applyOutcome({ ...old, text: "đã sửa" }, { kind: "draft", summary: "Bản mới (mẫu)", namesRemoved: true });
    expect(r.draft).toEqual({ text: "Bản mới (mẫu)", original: "Bản mới (mẫu)", namesRemoved: true });
    expect(r.phase).toEqual({ status: "idle" });
  });

  it("a failed call keeps the old draft, edits included, and shows the error", () => {
    const edited = { ...old, text: "đã sửa" };
    expect(applyOutcome(edited, { kind: "unavailable" })).toEqual({ draft: edited, phase: { status: "error", kind: "unavailable" } });
    expect(applyOutcome(edited, { kind: "off" })).toEqual({ draft: edited, phase: { status: "error", kind: "off" } });
    expect(applyOutcome(null, { kind: "unavailable" }).draft).toBeNull();
  });
});
