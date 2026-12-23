import { describe, expect, it } from "vitest";
import type { ClassNoticePreview } from "@/features/classes/session-guests-types";
import { afterClashRefusal, noticeUnknown } from "./class-form-state";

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
