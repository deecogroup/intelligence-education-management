import { describe, expect, it } from "vitest";
import { createPromotionSchema, updatePromotionSchema, emptyPromotionDraft, fieldErrorsOf, formatPercentBp, isIsoDate, parsePercentTyped, parsePromotionDraft, type PromotionDraft } from "./form";

const B1 = "00000000-0000-4000-8000-00000000a011";
const C1 = "00000000-0000-4000-8000-00000000a0c1";
const draft = (extra: Partial<PromotionDraft> = {}): PromotionDraft => ({ ...emptyPromotionDraft("2026-12-09", [B1]), name: "Ưu đãi (mẫu)", percent: "10", ...extra });

describe("percent as typed (basis points)", () => {
  it("reads up to two decimals with a comma or a dot and keeps integers only", () => {
    expect(parsePercentTyped("12")).toBe(1200);
    expect(parsePercentTyped("12,5")).toBe(1250);
    expect(parsePercentTyped("12.25 %")).toBe(1225);
    expect(parsePercentTyped("100")).toBe(10000);
    expect(parsePercentTyped("150")).toBe(15000);
    expect(parsePercentTyped("12,345")).toBeNull();
    expect(parsePercentTyped("abc")).toBeNull();
    expect(parsePercentTyped("")).toBeNull();
  });
  it("formats basis points the Vietnamese way", () => {
    expect(formatPercentBp(1250)).toBe("12,5");
    expect(formatPercentBp(1000)).toBe("10");
    expect(formatPercentBp(5)).toBe("0,05");
  });
});

describe("the form as typed", () => {
  it("accepts a percent promotion for all courses at one branch", () => {
    const r = parsePromotionDraft(draft());
    expect(r).toMatchObject({ ok: true, body: { discountType: "percent", percentBp: 1000, amountVnd: null, allCourses: true, allBranches: true, branchIds: [], validTo: null, usageLimit: null } });
  });
  it("refuses a percent above 100 and 0, an empty name and a malformed amount", () => {
    expect(parsePromotionDraft(draft({ percent: "100,01" }))).toMatchObject({ ok: false, errors: { percentBp: "promotion.percent_over" } });
    expect(parsePromotionDraft(draft({ percent: "0" }))).toMatchObject({ ok: false, errors: { percentBp: "validation.invalid" } });
    expect(parsePromotionDraft(draft({ name: " " }))).toMatchObject({ ok: false, errors: { name: "validation.required" } });
    expect(parsePromotionDraft(draft({ discountType: "amount", amount: "abc" }))).toMatchObject({ ok: false, errors: { amountVnd: "validation.invalid" } });
    expect(parsePromotionDraft(draft({ discountType: "amount", amount: "500.000" }))).toMatchObject({ ok: true, body: { amountVnd: 500000, percentBp: null } });
  });
  it("needs courses and branches unless 'all', and an end date not before the start", () => {
    expect(parsePromotionDraft(draft({ allCourses: false }))).toMatchObject({ ok: false, errors: { courseIds: "promotion.courses_required" } });
    expect(parsePromotionDraft(draft({ allCourses: false, courseIds: [C1] }))).toMatchObject({ ok: true, body: { courseIds: [C1] } });
    expect(parsePromotionDraft(draft({ allBranches: false, branchIds: [] }))).toMatchObject({ ok: false, errors: { branchIds: "promotion.branches_required" } });
    expect(parsePromotionDraft(draft({ validTo: "2026-12-08" }))).toMatchObject({ ok: false, errors: { validTo: "promotion.dates_invalid" } });
    expect(parsePromotionDraft(draft({ validTo: "2026-12-09" }))).toMatchObject({ ok: true });
    expect(parsePromotionDraft(draft({ validFrom: "2026-02-30" }))).toMatchObject({ ok: false, errors: { validFrom: "validation.invalid" } });
  });
  it("a usage limit is a positive whole number or empty", () => {
    expect(parsePromotionDraft(draft({ usageLimit: "5" }))).toMatchObject({ ok: true, body: { usageLimit: 5 } });
    expect(parsePromotionDraft(draft({ usageLimit: "0" }))).toMatchObject({ ok: false, errors: { usageLimit: "validation.invalid" } });
    expect(parsePromotionDraft(draft({ usageLimit: "2,5" }))).toMatchObject({ ok: false, errors: { usageLimit: "validation.invalid" } });
  });
});

describe("the server schema", () => {
  const body = { name: "A", kind: "standard", discountType: "percent", percentBp: 10001, amountVnd: null, allCourses: true, courseIds: [], allBranches: true, branchIds: [], validFrom: "2026-12-09", validTo: null, combinable: false, usageLimit: null };
  it("names the field, not the wrapper, and refuses a percent above 10000 basis points", () => {
    const r = createPromotionSchema.safeParse({ status: "draft", body });
    expect(r.success).toBe(false);
    if (!r.success) expect(fieldErrorsOf(r.error)).toEqual({ percentBp: "promotion.percent_over" });
  });
  it("refuses a percent promotion that also carries an amount, and a status other than draft or active", () => {
    expect(createPromotionSchema.safeParse({ status: "draft", body: { ...body, percentBp: 1000, amountVnd: 5 } }).success).toBe(false);
    expect(createPromotionSchema.safeParse({ status: "withdrawn", body: { ...body, percentBp: 1000 } }).success).toBe(false);
    expect(createPromotionSchema.safeParse({ status: "draft", body: { ...body, percentBp: 1000 } }).success).toBe(true);
  });
  it("tells real calendar days from impossible ones", () => {
    expect(isIsoDate("2026-12-31")).toBe(true);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("2026-12-9")).toBe(false);
  });
});

describe("promotion kind and early-renewal window (#112)", () => {
  it("an update or create body without kind is refused (no silent default to standard)", () => {
    const r = parsePromotionDraft(draft({ kind: "sibling" }));
    if (!r.ok) throw new Error("expected ok");
    const noKind: Partial<typeof r.body> = { ...r.body };
    delete noKind.kind;
    expect(updatePromotionSchema.safeParse({ promotionId: B1, version: 0, body: noKind }).success).toBe(false);
    expect(updatePromotionSchema.safeParse({ promotionId: B1, version: 0, body: r.body }).success).toBe(true);
    expect(createPromotionSchema.safeParse({ status: "draft", body: noKind }).success).toBe(false);
  });
  it("a standard draft sends no window", () => {
    expect(parsePromotionDraft(draft())).toMatchObject({ ok: true, body: { kind: "standard", renewalWindowDays: null } });
  });
  it("a sibling promotion needs no window", () => {
    expect(parsePromotionDraft(draft({ kind: "sibling", renewalWindowDays: "30" }))).toMatchObject({ ok: true, body: { kind: "sibling", renewalWindowDays: null } });
  });
  it("early renewal needs a window of 1-365 days", () => {
    expect(parsePromotionDraft(draft({ kind: "early_renewal", renewalWindowDays: "14" }))).toMatchObject({ ok: true, body: { kind: "early_renewal", renewalWindowDays: 14 } });
    expect(parsePromotionDraft(draft({ kind: "early_renewal", renewalWindowDays: "365" })).ok).toBe(true);
    for (const bad of ["", "0", "366", "1.5", "abc", "-3"]) {
      const r = parsePromotionDraft(draft({ kind: "early_renewal", renewalWindowDays: bad }));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.errors.renewalWindowDays).toBeDefined();
    }
  });
  it("the server schema refuses a window on other kinds and none on early renewal", () => {
    const base = { ...(parsePromotionDraft(draft()) as { ok: true; body: object }).body };
    expect(createPromotionSchema.safeParse({ status: "draft", body: { ...base, kind: "sibling", renewalWindowDays: 10 } }).success).toBe(false);
    expect(createPromotionSchema.safeParse({ status: "draft", body: { ...base, kind: "early_renewal", renewalWindowDays: null } }).success).toBe(false);
    expect(createPromotionSchema.safeParse({ status: "draft", body: { ...base, kind: "early_renewal", renewalWindowDays: 10 } }).success).toBe(true);
    expect(createPromotionSchema.safeParse({ status: "draft", body: base }).success).toBe(true);
  });
});
