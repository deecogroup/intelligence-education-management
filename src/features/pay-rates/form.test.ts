import { describe, expect, it } from "vitest";
import { createRatesSchema, emptyRateDraft, isIsoDay, parseRateDraft, previewRateSchema, scopeOf, startsInApprovedPeriod, updateRateSchema } from "./form";

const T = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-0000000000b1";
const COURSE = "00000000-0000-4000-8000-0000000000c1";

describe("isIsoDay", () => {
  it("accepts real calendar days only", () => {
    expect(isIsoDay("2026-12-09")).toBe(true);
    expect(isIsoDay("2028-02-29")).toBe(true);
    for (const bad of ["2027-02-29", "2026-13-01", "2026-12-32", "09/12/2026", "", "2026-1-1"]) expect(isIsoDay(bad), bad).toBe(false);
  });
});

describe("createRatesSchema", () => {
  const base = { teacherId: T, branchIds: [B], unit: "per_session", amountVnd: 250_000, effectiveFrom: "2027-01-01" };
  it("takes branch ids or \"all\", a unit, whole VND from 1 to 999 999 999 999 and a real day", () => {
    expect(createRatesSchema.safeParse(base).success).toBe(true);
    expect(createRatesSchema.safeParse({ ...base, branchIds: "all", unit: "per_hour" }).success).toBe(true);
    for (const bad of [{ amountVnd: 0 }, { amountVnd: 1.5 }, { amountVnd: 1_000_000_000_000 }, { unit: "per_month" }, { effectiveFrom: "2027-02-30" }, { branchIds: [] }, { branchIds: "some" }, { extra: 1 }]) {
      expect(createRatesSchema.safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("never takes a course and a level together; a level is trimmed", () => {
    expect(createRatesSchema.safeParse({ ...base, courseId: COURSE, level: "B1" }).success).toBe(false);
    expect(createRatesSchema.safeParse({ ...base, courseId: COURSE, level: null }).success).toBe(true);
    const r = createRatesSchema.safeParse({ ...base, level: "  B1 " });
    expect(r.success && r.data.level).toBe("B1");
    expect(createRatesSchema.safeParse({ ...base, level: "   " }).success).toBe(false);
    expect(createRatesSchema.safeParse({ ...base, level: "x".repeat(51) }).success).toBe(false);
  });
});

describe("updateRateSchema and previewRateSchema", () => {
  it("a correction names only unit, amount and day (never teacher, branch, course or level)", () => {
    const body = { rateId: T, version: 1, unit: "per_hour", amountVnd: 1, effectiveFrom: "2027-01-01" };
    expect(updateRateSchema.safeParse(body).success).toBe(true);
    expect(updateRateSchema.safeParse({ ...body, courseId: COURSE }).success).toBe(false);
    expect(updateRateSchema.safeParse({ ...body, version: -1 }).success).toBe(false);
  });
  it("a preview takes a sample session and an optional draft with the same rules", () => {
    const sample = { teacherId: T, branchId: B, courseId: null, day: "2026-12-01" };
    expect(previewRateSchema.safeParse(sample).success).toBe(true);
    expect(previewRateSchema.safeParse({ ...sample, draft: { unit: "per_hour", amountVnd: 10, effectiveFrom: "2026-12-01" } }).success).toBe(true);
    expect(previewRateSchema.safeParse({ ...sample, draft: { unit: "per_hour", amountVnd: 0, effectiveFrom: "2026-12-01" } }).success).toBe(false);
    expect(previewRateSchema.safeParse({ ...sample, day: "soon" }).success).toBe(false);
  });
});

describe("scope and the backdated warning", () => {
  it("derives the scope from the row", () => {
    expect(scopeOf({ courseId: COURSE, level: null })).toBe("course");
    expect(scopeOf({ courseId: null, level: "B1" })).toBe("level");
    expect(scopeOf({ courseId: null, level: null })).toBe("general");
  });
  it("warns when the day is on or before the end of the latest approved period", () => {
    expect(startsInApprovedPeriod("2020-01-31", "2020-01-31")).toBe(true);
    expect(startsInApprovedPeriod("2019-12-01", "2020-01-31")).toBe(true);
    expect(startsInApprovedPeriod("2020-02-01", "2020-01-31")).toBe(false);
    expect(startsInApprovedPeriod("2020-01-01", null)).toBe(false);
  });
});

describe("parseRateDraft", () => {
  const draft = { ...emptyRateDraft("2026-12-09"), amount: "250.000" };
  it("reads the typed amount and picks the scope's field", () => {
    expect(parseRateDraft(draft)).toEqual({ ok: true, rate: { unit: "per_session", amountVnd: 250_000, effectiveFrom: "2026-12-09", courseId: null, level: null } });
    expect(parseRateDraft({ ...draft, scope: "level", level: " B1 ", courseId: COURSE })).toMatchObject({ ok: true, rate: { level: "B1", courseId: null } });
    expect(parseRateDraft({ ...draft, scope: "course", courseId: COURSE, level: "B1" })).toMatchObject({ ok: true, rate: { courseId: COURSE, level: null } });
  });
  it("names each field that is missing or wrong", () => {
    expect(parseRateDraft({ ...draft, amount: "" })).toEqual({ ok: false, errors: { amount: "validation.required" } });
    expect(parseRateDraft({ ...draft, amount: "abc", effectiveFrom: "" })).toEqual({ ok: false, errors: { amount: "validation.invalid", effectiveFrom: "validation.required" } });
    expect(parseRateDraft({ ...draft, effectiveFrom: "2026-02-30" })).toEqual({ ok: false, errors: { effectiveFrom: "validation.invalid" } });
    expect(parseRateDraft({ ...draft, scope: "course" })).toEqual({ ok: false, errors: { courseId: "validation.required" } });
    expect(parseRateDraft({ ...draft, scope: "level" })).toEqual({ ok: false, errors: { level: "validation.required" } });
  });
});
