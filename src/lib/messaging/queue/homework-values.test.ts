import { describe, expect, it } from "vitest";
import { MESSAGE_TEXT_MAX } from "@/db/schema";
import { TEMPLATE_PARAMS } from "@/lib/messaging/templates/params";
import { classNamesPhrase, homeworkPhrase, renderMessage, templateValues, type RenderValues } from "./values";

describe("homeworkPhrase (bai_tap)", () => {
  it("lists every title when they fit", () => {
    expect(homeworkPhrase(2, ["Unit 3", "Unit 4"])).toBe("Unit 3, Unit 4");
    expect(homeworkPhrase(1, ["Unit 3"])).toBe("Unit 3");
  });
  it("cuts to the first titles and 'và N bài khác', then to the count", () => {
    const long = ["Unit 3 Reading", "Unit 4 Listening", "Unit 5 Writing", "Unit 6"];
    const p = homeworkPhrase(4, long)!;
    expect(p).toBe("Unit 3 Reading và 3 bài khác");
    expect(homeworkPhrase(2, ["x".repeat(40), "y"])).toBe("2 bài tập");
    for (const phrase of [p, homeworkPhrase(2, ["x".repeat(40), "y"])!]) expect([...phrase].length).toBeLessThanOrEqual(TEMPLATE_PARAMS.bai_tap.maxLength);
  });
  it("falls back to the count when the titles do not match the count, and is null without exercises", () => {
    expect(homeworkPhrase(3, ["Unit 3"])).toBe("3 bài tập");
    expect(homeworkPhrase(0, [])).toBeNull();
    expect(homeworkPhrase(null, null)).toBeNull();
  });
});

describe("classNamesPhrase (ten_lop)", () => {
  it("keeps what fits, cuts whole names with 'và N lớp khác', never exceeds the maximum", () => {
    expect(classNamesPhrase("A1-01, B2-02")).toBe("A1-01, B2-02");
    const cut = classNamesPhrase("Lớp Anh 1, Lớp Anh 2, Lớp Anh 3")!;
    expect(cut).toBe("Lớp Anh 1 và 2 lớp khác");
    expect([...cut].length).toBeLessThanOrEqual(TEMPLATE_PARAMS.ten_lop.maxLength);
  });
  it("cuts a single over-long name with an ellipsis", () => {
    const p = classNamesPhrase("x".repeat(50))!;
    expect([...p]).toHaveLength(TEMPLATE_PARAMS.ten_lop.maxLength);
    expect(p.endsWith("…")).toBe(true);
    expect(classNamesPhrase(null)).toBeNull();
  });
});

describe("templateValues for a homework reminder", () => {
  const v: RenderValues = {
    relatedOk: true, cancelled: false, centerName: "Trung tâm Mẫu A", studentName: "Lê Thu Hà (Mẫu)", className: "A1-01", branchName: null,
    sessionStartsAt: null, previousStartsAt: null, dueDate: "2026-12-14", absenceFrom: null, absenceTo: null, courseName: null,
    amountDueVnd: null, paymentDueDate: null, sessionsLeft: null, portalAccountId: null, classSessionId: null, changeKind: null,
    changeCount: null, roomName: null, previousClassName: null, exerciseCount: 2, exerciseTitles: ["Unit 3", "Unit 4"],
  };
  const ctx = { recipientKind: "guardian" as const, timeZone: "Asia/Ho_Chi_Minh", params: {}, link: null };
  it("fills bai_tap from the worker, never from a job's params", () => {
    expect(templateValues(v, ctx).bai_tap).toBe("Unit 3, Unit 4");
    expect(templateValues(v, { ...ctx, params: { bai_tap: "Điều khác" } }).bai_tap).toBe("Unit 3, Unit 4");
    expect(templateValues({ ...v, exerciseCount: null, exerciseTitles: null }, { ...ctx, params: { bai_tap: "Điều khác" } }).bai_tap).toBeNull();
  });
  it("renders a text with the list", () => {
    const r = renderMessage("Lớp {ten_lop}, hạn {han_nop}. Bài tập: {bai_tap}.", templateValues(v, ctx));
    expect(r).toEqual({ ok: true, text: "Lớp A1-01, hạn 14/12/2026. Bài tập: Unit 3, Unit 4." });
    expect(MESSAGE_TEXT_MAX).toBeGreaterThan(0);
  });
});
