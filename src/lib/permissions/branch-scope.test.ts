import { describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import { ALL_BRANCHES, branchScopeFromSelection, parseBranchSelection, requireBranchAccess } from "./branch-scope";
import { ForbiddenError, type PermissionContext } from "./map";

const X = "00000000-0000-4000-8000-0000000000a1";
const Y = "00000000-0000-4000-8000-0000000000a2";
const OTHER_CENTER = "00000000-0000-4000-8000-0000000000b1";

const ctx = (role: StaffRole, branchIds: string[]): PermissionContext => ({
  tenantId: "00000000-0000-4000-8000-000000000000",
  userId: "00000000-0000-4000-8000-000000000101",
  role,
  branchIds,
});

describe("branchScopeFromSelection (switcher cookie)", () => {
  it("a user with one branch always works in it and gets no switcher", () => {
    for (const stored of [null, ALL_BRANCHES, X, Y, "rubbish"]) {
      expect(branchScopeFromSelection(ctx("branch_manager", [X]), stored)).toEqual({
        selected: X,
        branchIds: [X],
        switchable: false,
      });
    }
  });

  it("a user with several branches defaults to all of them", () => {
    expect(branchScopeFromSelection(ctx("accountant", [X, Y]), null)).toEqual({
      selected: ALL_BRANCHES,
      branchIds: [X, Y],
      switchable: true,
    });
    expect(branchScopeFromSelection(ctx("accountant", [X, Y]), ALL_BRANCHES).selected).toBe(ALL_BRANCHES);
  });

  it("keeps a chosen branch from the user's list", () => {
    expect(branchScopeFromSelection(ctx("accountant", [X, Y]), Y)).toEqual({
      selected: Y,
      branchIds: [Y],
      switchable: true,
    });
    expect(branchScopeFromSelection(ctx("accountant", [X, Y]), Y.toUpperCase()).selected).toBe(Y);
  });

  it("never returns a branch outside the list (edited or revoked cookie)", () => {
    for (const stored of [OTHER_CENTER, "rubbish", "", `${X},${OTHER_CENTER}`]) {
      const scope = branchScopeFromSelection(ctx("accountant", [X, Y]), stored);
      expect(scope.selected).toBe(ALL_BRANCHES);
      expect(scope.branchIds).toEqual([X, Y]);
    }
  });

  it("a user without branches has nothing to switch", () => {
    expect(branchScopeFromSelection(ctx("sales", []), X)).toEqual({ selected: null, branchIds: [], switchable: false });
  });
});

describe("parseBranchSelection", () => {
  it("accepts all or a uuid only", () => {
    expect(parseBranchSelection("all")).toBe("all");
    expect(parseBranchSelection(X)).toBe(X);
    expect(parseBranchSelection("ALL")).toBeNull();
    expect(parseBranchSelection("1; drop")).toBeNull();
    expect(parseBranchSelection(42)).toBeNull();
  });
});

describe("requireBranchAccess (a branch named by the client)", () => {
  it("allows the user's own branch", () => {
    expect(requireBranchAccess(ctx("sales", [Y]), Y, "write", "import")).toEqual([Y]);
  });

  it("refuses another branch with ForbiddenError, even with a valid id", () => {
    expect(() => requireBranchAccess(ctx("sales", [Y]), X, "write", "import")).toThrow(ForbiddenError);
    expect(() => requireBranchAccess(ctx("sales", [Y]), OTHER_CENTER, "read", "branches")).toThrow(
      expect.objectContaining({ reason: "branch", branchId: OTHER_CENTER }),
    );
  });

  it("all = the user's branches where the action is allowed; refused for roles without it", () => {
    expect(requireBranchAccess(ctx("accountant", [X, Y]), ALL_BRANCHES, "read", "tuition")).toEqual([X, Y]);
    expect(() => requireBranchAccess(ctx("hr", [X, Y]), ALL_BRANCHES, "read", "tuition")).toThrow(
      expect.objectContaining({ reason: "role" }),
    );
  });
});
