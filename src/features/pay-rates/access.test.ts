import { describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import type { PermissionContext } from "@/lib/permissions/map";
import { canOpenPayRates, payReadableBranches } from "./access";

const X = "00000000-0000-4000-8000-0000000000a1";
const Y = "00000000-0000-4000-8000-0000000000a2";
const ctx = (role: StaffRole, branchIds: string[]): PermissionContext => ({
  tenantId: "00000000-0000-4000-8000-000000000000",
  userId: "00000000-0000-4000-8000-000000000101",
  role,
  branchIds,
});

// Issue #306: the pay-rates button of the teacher list and the pay list use the same rule.
describe("canOpenPayRates", () => {
  it("shows the button to a branch manager only for teachers at one of their branches", () => {
    const bm = ctx("branch_manager", [X]);
    expect(canOpenPayRates(bm, [X])).toBe(true);
    expect(canOpenPayRates(bm, [Y, X])).toBe(true);
    expect(canOpenPayRates(bm, [Y])).toBe(false);
    expect(canOpenPayRates(bm, [])).toBe(false);
  });

  it("lets the owner, accountants and HR open rates at their branches", () => {
    expect(canOpenPayRates(ctx("owner", [X, Y]), [Y])).toBe(true);
    expect(canOpenPayRates(ctx("accountant", [X]), [X])).toBe(true);
    expect(canOpenPayRates(ctx("accountant", [X]), [Y])).toBe(false);
    expect(canOpenPayRates(ctx("hr", [Y]), [Y])).toBe(true);
  });

  it("refuses sales and teacher logins (a teacher has their own screen)", () => {
    expect(canOpenPayRates(ctx("sales", [X]), [X])).toBe(false);
    expect(canOpenPayRates(ctx("teacher", [X]), [X])).toBe(false);
  });
});

describe("payReadableBranches", () => {
  it("keeps only the branches where pay is readable, without duplicates", () => {
    expect(payReadableBranches(ctx("branch_manager", [X]), [Y, X, X])).toEqual([X]);
    expect(payReadableBranches(ctx("sales", [X]), [X])).toEqual([]);
  });
});
