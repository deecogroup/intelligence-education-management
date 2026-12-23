import { describe, expect, it } from "vitest";
import type { ClassNoticePreview } from "@/features/classes/session-guests-types";
import { afterClashRefusal, answerFromPreview, noticeUnknown, previewNoAnswer } from "./class-form-state";

const notice: ClassNoticePreview = { changes: ["roomId"], available: true, blocked: null, defaultOn: true, studentCount: 3, consentedCount: 2 };
const guest = { studentId: "s1" } as never;

describe("noticeUnknown (fast save)", () => {
  const base = { edit: true, changed: true, hasQuestion: true, checking: false, failed: false };
  it("blocks Save while the preview runs or after it failed, for an edit that changes teacher, room, timetable or start date", () => {
    expect(noticeUnknown({ ...base, checking: true })).toBe(true);
    expect(noticeUnknown({ ...base, failed: true })).toBe(true);
  });
  it("does not block when the answer is in, nothing relevant changed, or it is a new class", () => {
    expect(noticeUnknown(base)).toBe(false);
    expect(noticeUnknown({ ...base, changed: false, checking: true })).toBe(false);
    expect(noticeUnknown({ ...base, edit: false, checking: true })).toBe(false);
  });
});

describe("afterClashRefusal", () => {
  it("keeps the notice and guests of the same question, so a second save sends the box's real state", () => {
    const out = afterClashRefusal({ key: "k", report: null, notice, guests: [guest] }, "k", { clashes: [] });
    expect(out).toEqual({ key: "k", report: { clashes: [] }, notice, guests: [guest] });
  });
  it("drops them when the previous answer belonged to another question", () => {
    expect(afterClashRefusal({ key: "old", report: null, notice, guests: [guest] }, "k", {})).toMatchObject({ notice: null, guests: [] });
    expect(afterClashRefusal(null, "k", {})).toMatchObject({ notice: null, guests: [] });
  });
});

describe("answerFromPreview (a refusal is not 'no answer')", () => {
  const slots = [
    { weekday: 1, startTime: "08:00", endTime: "09:30" },
    { weekday: 1, startTime: "09:00", endTime: "10:00" },
  ];
  it("keeps a field refusal (overlapping slots) with the slots it indexes, and offers no retry", () => {
    const a = answerFromPreview("k", slots, { ok: false, error: { code: "validation", fields: { "slots.1": "classes.slots_overlap" } } } as never);
    expect(a.refusal?.fields).toEqual({ "slots.1": "classes.slots_overlap" });
    expect(a.slots).toEqual(slots);
    expect(a.report).toBeNull();
    expect(previewNoAnswer(a)).toBe(false);
    // Save stays blocked until the input is edited (a new question), so it is not a silent action either.
    expect(noticeUnknown({ edit: true, changed: true, hasQuestion: true, checking: false, failed: previewNoAnswer(a) || !!a.refusal })).toBe(true);
  });
  it("treats a thrown or internal failure as no answer (retry)", () => {
    expect(previewNoAnswer(answerFromPreview("k", slots, null))).toBe(true);
    expect(previewNoAnswer(answerFromPreview("k", slots, { ok: false, error: { code: "internal" } } as never))).toBe(true);
  });
  it("passes a good answer through", () => {
    const a = answerFromPreview("k", slots, { ok: true, data: { clashes: [], notice, guests: [guest] } } as never);
    expect(a).toMatchObject({ key: "k", notice, guests: [guest] });
    expect(previewNoAnswer(a)).toBe(false);
  });
});
