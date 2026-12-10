import { describe, expect, it } from "vitest";
import { checkResultRow, checkSheetFields, createSheetSchema, planResults, saveResultsSchema, type CheckedResult, type StoredResult } from "./schema";

const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLASS = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("createSheetSchema", () => {
  const base = { classId: CLASS, kind: "mid_course", assessedOn: "2026-11-20", maxScore: "10", scale: "Thang 10" };
  it("accepts a sheet", () => {
    expect(createSheetSchema.safeParse(base).success).toBe(true);
  });
  it("refuses a placement, an impossible day and extra keys", () => {
    expect(createSheetSchema.safeParse({ ...base, kind: "placement" }).success).toBe(false);
    expect(createSheetSchema.safeParse({ ...base, assessedOn: "2026-02-30" }).success).toBe(false);
    expect(createSheetSchema.safeParse({ ...base, branchId: S1 }).success).toBe(false);
  });
});

describe("checkSheetFields", () => {
  const ok = { kind: "end_of_course" as const, assessedOn: "2026-12-01", maxScore: "7,5", scale: "  Thang   điểm  " };
  it("normalises the top score and the label", () => {
    expect(checkSheetFields(ok)).toEqual({ ok: true, value: { kind: "end_of_course", assessedOn: "2026-12-01", maxScore: "7.50", scale: "Thang điểm" } });
  });
  it("names the bad fields", () => {
    expect(checkSheetFields({ ...ok, maxScore: "0", scale: " " })).toEqual({ ok: false, fields: { maxScore: "assessments.max_invalid", scale: "validation.required" } });
    expect(checkSheetFields({ ...ok, maxScore: "", scale: "x".repeat(51) })).toEqual({ ok: false, fields: { maxScore: "validation.required", scale: "validation.too_long" } });
    expect(checkSheetFields({ ...ok, maxScore: "10,555" })).toMatchObject({ ok: false, fields: { maxScore: "assessments.max_invalid" } });
  });
});

describe("checkResultRow (AC2)", () => {
  const row = { studentId: S1, assessmentId: null, version: null, score: "", level: "", comment: "" };
  it("accepts a score on the scale and normalises text", () => {
    expect(checkResultRow({ ...row, score: "8,5", level: " B1 ", comment: " Tốt " }, "10.00")).toEqual({
      ok: true,
      value: { studentId: S1, assessmentId: null, version: null, score: "8.50", level: "B1", comment: "Tốt" },
    });
    expect(checkResultRow(row, "10.00")).toMatchObject({ ok: true, value: { score: null, level: null, comment: null } });
  });
  it("refuses a score outside the scale, by one hundredth too", () => {
    expect(checkResultRow({ ...row, score: "10,01" }, "10.00")).toEqual({ ok: false, fields: { [`${S1}.score`]: "assessments.score_above_max" } });
    expect(checkResultRow({ ...row, score: "-1" }, "10.00")).toEqual({ ok: false, fields: { [`${S1}.score`]: "assessments.score_invalid" } });
    expect(checkResultRow({ ...row, score: "abc" }, "10.00")).toEqual({ ok: false, fields: { [`${S1}.score`]: "assessments.score_invalid" } });
    expect(checkResultRow({ ...row, score: "10" }, "10.00").ok).toBe(true);
  });
  it("limits the level and comment", () => {
    const r = checkResultRow({ ...row, level: "x".repeat(51), comment: "y".repeat(2001) }, "10.00");
    expect(r).toEqual({ ok: false, fields: { [`${S1}.level`]: "validation.too_long", [`${S1}.comment`]: "validation.too_long" } });
  });
});

describe("saveResultsSchema", () => {
  it("caps the rows and refuses unknown keys", () => {
    const row = { studentId: S1, assessmentId: null, version: null, score: "1", level: "", comment: "" };
    expect(saveResultsSchema.safeParse({ sheetId: CLASS, rows: [row] }).success).toBe(true);
    expect(saveResultsSchema.safeParse({ sheetId: CLASS, rows: Array.from({ length: 201 }, () => row) }).success).toBe(false);
    expect(saveResultsSchema.safeParse({ sheetId: CLASS, rows: [{ ...row, enteredBy: S2 }] }).success).toBe(false);
  });
});

describe("planResults", () => {
  const checked = (o: Partial<CheckedResult>): CheckedResult => ({ studentId: S1, assessmentId: null, version: null, score: null, level: null, comment: null, ...o });
  const stored = (o: Partial<StoredResult> = {}): ReadonlyMap<string, StoredResult> => new Map([[S1, { assessmentId: A1, version: 2, score: "7.50", level: null, comment: null, ...o }]]);

  it("inserts a new result and skips an empty new row", () => {
    expect(planResults([checked({ score: "8.00" })], new Map()).inserts).toHaveLength(1);
    expect(planResults([checked({})], new Map())).toEqual({ inserts: [], updates: [], deletes: [], stale: [] });
  });
  it("updates a changed result with the stored version, and skips an equal one (a repeated save writes nothing)", () => {
    const changed = planResults([checked({ assessmentId: A1, version: 2, score: "9.00" })], stored());
    expect(changed.updates).toEqual([{ ...checked({ assessmentId: A1, version: 2, score: "9.00" }), assessmentId: A1, version: 2 }]);
    expect(planResults([checked({ assessmentId: A1, version: 2, score: "7.50" })], stored())).toEqual({ inserts: [], updates: [], deletes: [], stale: [] });
  });
  it("deletes a cleared result", () => {
    expect(planResults([checked({ assessmentId: A1, version: 2 })], stored()).deletes).toEqual([{ assessmentId: A1, version: 2, studentId: S1 }]);
  });
  it("is stale when the screen's version is old and the content differs, or the result is gone", () => {
    expect(planResults([checked({ assessmentId: A1, version: 1, score: "9.00" })], stored()).stale).toEqual([S1]);
    expect(planResults([checked({ assessmentId: null, version: null, score: "9.00" })], stored()).stale).toEqual([S1]);
    expect(planResults([checked({ assessmentId: A1, version: 2, score: "9.00" })], new Map()).stale).toEqual([S1]);
    // The same content under an old version is not stale: nothing to write.
    expect(planResults([checked({ assessmentId: A1, version: 1, score: "7.50" })], stored()).stale).toEqual([]);
  });
});
