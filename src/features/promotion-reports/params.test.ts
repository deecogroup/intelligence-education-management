import { describe, expect, it } from "vitest";
import { parseExportReport, parsePromotionParams, promotionQuery } from "./params";

const BRANCH = "0b7e2f1e-8b5d-4c43-9a7a-2f5b0d3a4c11";
describe("parsePromotionParams", () => {
  it("defaults to six months ending with the current month and no filters", () => {
    const p = parsePromotionParams({}, "2026-06");
    expect(p).toMatchObject({ from: "2026-01", to: "2026-06", months: 6, branchId: null, type: null, promotionId: null, ref: null });
  });
  it("a months preset wins over from and to", () => {
    expect(parsePromotionParams({ months: "3", from: "2026-01", to: "2026-02" }, "2026-06")).toMatchObject({ from: "2026-04", to: "2026-06", months: 3 });
  });
  it("reads a type, a promotion and a referral step, lower-casing the id", () => {
    const p = parsePromotionParams({ type: "sibling", promotion: BRANCH.toUpperCase(), ref: "rewarded", branch: BRANCH }, "2026-06");
    expect(p).toMatchObject({ type: "sibling", promotionId: BRANCH, ref: "rewarded", branchId: BRANCH, branchProblem: false });
  });
  it("ignores an unknown type, step or promotion and flags a malformed branch", () => {
    const p = parsePromotionParams({ type: "free", ref: "x", promotion: "nope", branch: "nope" }, "2026-06");
    expect(p).toMatchObject({ type: null, ref: null, promotionId: null, branchId: null, branchProblem: true });
  });
});

describe("promotionQuery", () => {
  it("writes only what is set", () => {
    expect(promotionQuery({})).toBe("");
    expect(promotionQuery({ branchId: BRANCH, from: "2026-02", to: "2026-02", type: "voucher" })).toBe(`?branch=${BRANCH}&from=2026-02&to=2026-02&type=voucher`);
    expect(promotionQuery({ from: "2026-01", to: "2026-06", ref: "enrolled", report: "referrals" })).toBe("?from=2026-01&to=2026-06&ref=enrolled&report=referrals");
  });
});

describe("parseExportReport", () => {
  it("accepts the three reports and nothing else", () => {
    expect(parseExportReport({ report: "discounts" })).toBe("discounts");
    expect(parseExportReport({ report: "referrals" })).toBe("referrals");
    expect(parseExportReport({ report: "promotions" })).toBe("promotions");
    expect(parseExportReport({ report: "all" })).toBeNull();
    expect(parseExportReport({})).toBeNull();
  });
});
