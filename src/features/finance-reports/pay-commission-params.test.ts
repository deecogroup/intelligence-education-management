import { describe, expect, it } from "vitest";
import { payrollDrillHref } from "./pay-commission-params";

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
