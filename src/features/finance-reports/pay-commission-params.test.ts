import { describe, expect, it } from "vitest";
import { parsePayCommissionParams, payrollDrillHref } from "./pay-commission-params";

describe("payrollDrillHref", () => {
  const base = { canPayroll: true, month: "2026-03" };
  it("links the all-branches figure to the month list", () => {
    expect(payrollDrillHref({ ...base, branchId: null, readableBranchIds: ["b1", "b2"] })).toBe("/staff/payroll?month=2026-03");
  });
  it("gives a per-branch figure no link when the caller reads several branches", () => {
    expect(payrollDrillHref({ ...base, branchId: "b1", readableBranchIds: ["b1", "b2"] })).toBeNull();
  });
  it("links a per-branch figure when that branch is the only one the caller reads", () => {
    expect(payrollDrillHref({ ...base, branchId: "b1", readableBranchIds: ["b1"] })).toBe("/staff/payroll?month=2026-03");
    expect(payrollDrillHref({ ...base, branchId: "b2", readableBranchIds: ["b1"] })).toBeNull();
  });
  it("never links without teacher_pay read", () => {
    expect(payrollDrillHref({ ...base, canPayroll: false, branchId: null, readableBranchIds: ["b1"] })).toBeNull();
  });
});

describe("parsePayCommissionParams (period presets, reports.md section 1a)", () => {
  const now = "2026-12";
  it("defaults to the six months ending with the current month, the 6 preset active", () => {
    expect(parsePayCommissionParams({}, now)).toMatchObject({ from: "2026-07", to: "2026-12", months: 6 });
  });
  it("resolves months=1|3|12 into from and to", () => {
    expect(parsePayCommissionParams({ months: "1" }, now)).toMatchObject({ from: "2026-12", to: "2026-12", months: 1 });
    expect(parsePayCommissionParams({ months: "3" }, now)).toMatchObject({ from: "2026-10", to: "2026-12", months: 3 });
    expect(parsePayCommissionParams({ months: "12" }, now)).toMatchObject({ from: "2026-01", to: "2026-12", months: 12 });
  });
  it("a valid months wins over from and to; an invalid one is ignored", () => {
    expect(parsePayCommissionParams({ months: "3", from: "2026-01", to: "2026-02" }, now)).toMatchObject({ from: "2026-10", months: 3 });
    expect(parsePayCommissionParams({ months: "5", from: "2026-01", to: "2026-02" }, now)).toMatchObject({ from: "2026-01", to: "2026-02", months: null });
  });
  it("a custom range has no active preset; one equal to a preset activates it", () => {
    expect(parsePayCommissionParams({ from: "2026-03", to: "2026-03" }, now).months).toBeNull();
    expect(parsePayCommissionParams({ from: "2026-10", to: "2026-12" }, now).months).toBe(3);
  });
});
