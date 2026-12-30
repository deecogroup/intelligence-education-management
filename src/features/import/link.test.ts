import { describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import type { PermissionContext } from "@/lib/permissions/map";
import { IMPORT_NAV_SEGMENTS, importHref, importLinkKinds, importNavPlacement, parseImportKind } from "./link";

const ctx = (role: StaffRole): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds: ["b1"] });
const placement = (role: StaffRole, paymentRoleOk = true) => importNavPlacement(importLinkKinds(ctx(role), paymentRoleOk));

describe("import link visibility (#646)", () => {
  it("owner and branch manager: every kind, entry under Students", () => {
    for (const role of ["owner", "branch_manager"] as const) {
      expect(importLinkKinds(ctx(role), true)).toEqual(expect.arrayContaining(["students", "enrolments", "payments", "rooms", "teachers", "classes"]));
      expect(placement(role)).toBe("students");
    }
  });
  it("sales: students, enrolments and classes, under Students; no teachers or rooms", () => {
    const kinds = importLinkKinds(ctx("sales"), true);
    expect(kinds).toEqual(expect.arrayContaining(["students", "enrolments", "classes"]));
    expect(kinds).not.toContain("teachers");
    expect(kinds).not.toContain("rooms");
    expect(placement("sales")).toBe("students");
  });
  it("HR: teachers only, entry under Teachers (no students section needed)", () => {
    expect(importLinkKinds(ctx("hr"), true)).toEqual(["teachers"]);
    expect(placement("hr")).toBe("teachers");
  });
  it("accountant: payments only, next to Tuition; none when left out of payments.record_roles", () => {
    expect(importLinkKinds(ctx("accountant"), true)).toEqual(["payments"]);
    expect(placement("accountant")).toBe("tuition");
    expect(importLinkKinds(ctx("accountant"), false)).toEqual([]);
    expect(placement("accountant", false)).toBeNull();
  });
  it("teachers see nothing", () => {
    expect(importLinkKinds(ctx("teacher"), true)).toEqual([]);
    expect(placement("teacher")).toBeNull();
  });
  it("has one nav segment per placement", () => {
    expect(new Set(Object.values(IMPORT_NAV_SEGMENTS)).size).toBe(3);
  });
  it("parses ?kind= to a known kind only", () => {
    expect(parseImportKind("teachers")).toBe("teachers");
    expect(parseImportKind(["classes", "rooms"])).toBe("classes");
    expect(parseImportKind("nope")).toBeUndefined();
    expect(parseImportKind(undefined)).toBeUndefined();
    expect(importHref("payments")).toBe("/staff/students/import?kind=payments");
    expect(importHref()).toBe("/staff/students/import");
  });
});
