import { describe, expect, it } from "vitest";
import { changedFields, checkPlacementResult, enteredFields, placementResultSchema, removePlacementResultSchema } from "./placement";

// Pure checks of a placement result (issue #165, defaults row 73): the typed fields, what changed.
const ID = "00000000-0000-4000-8000-000000000001";
const raw = (over: Record<string, string> = {}) => ({ assessedOn: "2027-02-07", score: "", maxScore: "", scale: "", level: "", comment: "", ...over });

describe("checkPlacementResult", () => {
  it("accepts a score with its maximum, scale, level and comment, and writes canonical text", () => {
    const r = checkPlacementResult(raw({ score: "6,5", maxScore: "9", scale: "  Thang   mẫu ", level: " Starters ", comment: " Nhận xét " }));
    expect(r).toEqual({ ok: true, value: { assessedOn: "2027-02-07", score: "6.50", maxScore: "9.00", scale: "Thang mẫu", level: "Starters", comment: "Nhận xét" } });
  });

  it("accepts a level only, or a comment only, with null for the rest", () => {
    expect(checkPlacementResult(raw({ level: "A2" }))).toMatchObject({ ok: true, value: { score: null, maxScore: null, scale: null, level: "A2", comment: null } });
    expect(checkPlacementResult(raw({ comment: "Ổn" }))).toMatchObject({ ok: true, value: { comment: "Ổn" } });
  });

  it("needs one of score, level or comment (a scale or maximum alone is not a result)", () => {
    expect(checkPlacementResult(raw())).toEqual({ ok: false, fields: { result: "validation.required" } });
    expect(checkPlacementResult(raw({ maxScore: "10", scale: "Thang 10" }))).toEqual({ ok: false, fields: { result: "validation.required" } });
  });

  it("refuses a score above the maximum, a score without a maximum, a negative, more than 2 decimals, a zero maximum", () => {
    expect(checkPlacementResult(raw({ score: "9,5", maxScore: "9" }))).toEqual({ ok: false, fields: { score: "assessments.score_above_max" } });
    expect(checkPlacementResult(raw({ score: "5" }))).toEqual({ ok: false, fields: { maxScore: "validation.required" } });
    expect(checkPlacementResult(raw({ score: "-1", maxScore: "9" }))).toEqual({ ok: false, fields: { score: "assessments.score_invalid" } });
    expect(checkPlacementResult(raw({ score: "1,234", maxScore: "9" }))).toEqual({ ok: false, fields: { score: "assessments.score_invalid" } });
    expect(checkPlacementResult(raw({ level: "A1", maxScore: "0" }))).toEqual({ ok: false, fields: { maxScore: "assessments.max_invalid" } });
    expect(checkPlacementResult(raw({ level: "A1", maxScore: "10000" }))).toEqual({ ok: false, fields: { maxScore: "assessments.max_invalid" } });
  });

  it("accepts the edges: zero, the maximum itself and 9999,99", () => {
    expect(checkPlacementResult(raw({ score: "0", maxScore: "9" }))).toMatchObject({ ok: true, value: { score: "0.00" } });
    expect(checkPlacementResult(raw({ score: "9", maxScore: "9" }))).toMatchObject({ ok: true, value: { score: "9.00" } });
    expect(checkPlacementResult(raw({ score: "9999,99", maxScore: "9999.99" }))).toMatchObject({ ok: true });
  });

  it("limits scale and level to 50 characters and the comment to 2000 (by characters, not bytes)", () => {
    expect(checkPlacementResult(raw({ level: "ế".repeat(50) })).ok).toBe(true);
    expect(checkPlacementResult(raw({ level: "x".repeat(51) }))).toEqual({ ok: false, fields: { level: "validation.too_long" } });
    expect(checkPlacementResult(raw({ level: "A1", scale: "x".repeat(51) }))).toEqual({ ok: false, fields: { scale: "validation.too_long" } });
    expect(checkPlacementResult(raw({ comment: "ế".repeat(2000) })).ok).toBe(true);
    expect(checkPlacementResult(raw({ comment: "x".repeat(2001) }))).toEqual({ ok: false, fields: { comment: "validation.too_long" } });
  });
});

describe("changedFields and enteredFields", () => {
  const stored = { assessedOn: "2027-02-07", score: "6.50", maxScore: "9.00", scale: "Thang mẫu", level: "Starters", comment: "Nhận xét" };
  const next = { assessedOn: "2027-02-07", score: "6.50", maxScore: "9.00", scale: "Thang mẫu", level: "Starters", comment: "Nhận xét" };

  it("names nothing for an equal result, and compares scores as numbers ('6.5' is '6.50')", () => {
    expect(changedFields(stored, next)).toEqual([]);
    expect(changedFields({ ...stored, score: "6.5" }, next)).toEqual([]);
  });

  it("names only the fields that differ, in a fixed order, never their values", () => {
    expect(changedFields(stored, { ...next, level: "Movers", score: "7.00", comment: null })).toEqual(["score", "level", "comment"]);
    expect(changedFields({ ...stored, score: null, maxScore: null }, next)).toEqual(["score", "maxScore"]);
    expect(changedFields(stored, { ...next, assessedOn: "2027-02-08", scale: null })).toEqual(["assessedOn", "scale"]);
  });

  it("a new result holds the date and every entered field", () => {
    expect(enteredFields({ ...next, scale: null, comment: null })).toEqual(["assessedOn", "score", "maxScore", "level"]);
    expect(enteredFields({ assessedOn: "2027-02-07", score: null, maxScore: null, scale: null, level: "A1", comment: null })).toEqual(["assessedOn", "level"]);
  });
});

describe("the input schemas", () => {
  it("need a test id and a real date, refuse unknown fields, and default the optional text to empty", () => {
    expect(placementResultSchema.safeParse({ placementTestId: ID, assessedOn: "2027-02-07", level: "A1" })).toMatchObject({ success: true, data: { score: "", comment: "" } });
    expect(placementResultSchema.safeParse({ placementTestId: "x", assessedOn: "2027-02-07" }).success).toBe(false);
    expect(placementResultSchema.safeParse({ placementTestId: ID, assessedOn: "2027-02-30" }).success).toBe(false);
    expect(placementResultSchema.safeParse({ placementTestId: ID, assessedOn: "" }).success).toBe(false);
    expect(placementResultSchema.safeParse({ placementTestId: ID, assessedOn: "2027-02-07", studentId: ID }).success).toBe(false);
    expect(placementResultSchema.safeParse({ placementTestId: ID, assessedOn: "2027-02-07", version: 0 }).success).toBe(false);
  });

  it("a removal needs the result id and its version", () => {
    expect(removePlacementResultSchema.safeParse({ assessmentId: ID, version: 1 }).success).toBe(true);
    expect(removePlacementResultSchema.safeParse({ assessmentId: ID }).success).toBe(false);
  });
});
