import { describe, expect, it } from "vitest";
import { canImport, type StaffContext, type StaffRole } from "./access";

const ctx = (role: StaffRole, branchIds = ["b1"]): StaffContext => ({ tenantId: "t1", userId: "u1", role, branchIds });

describe("canImport", () => {
  it.each(["owner", "branch_manager", "sales"] as const)("allows %s in their branch", (role) => {
    expect(canImport(ctx(role), "b1")).toBe(true);
  });

  it.each(["owner", "branch_manager", "sales"] as const)("refuses %s in another branch", (role) => {
    expect(canImport(ctx(role), "b2")).toBe(false);
  });

  it.each(["teacher", "hr", "accountant"] as const)("refuses %s", (role) => {
    expect(canImport(ctx(role), "b1")).toBe(false);
  });
});
