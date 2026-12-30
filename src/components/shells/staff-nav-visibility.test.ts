import { describe, expect, it } from "vitest";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { can, type PermissionContext, type PermissionResource } from "@/lib/permissions/map";
import { staffSectionPermission } from "@/lib/permissions/sections";
import { NAV } from "./nav-config";
import { permissionHiddenSegments } from "./staff-nav-visibility";

const ctx = (role: StaffRole): PermissionContext => ({
  tenantId: "00000000-0000-4000-8000-000000000000",
  userId: "00000000-0000-4000-8000-0000000000aa",
  role,
  branchIds: ["00000000-0000-4000-8000-0000000000b1"],
});

const visible = (role: StaffRole) => {
  const c = ctx(role);
  const hidden = new Set(permissionHiddenSegments(NAV.staff, (a, r) => can(c, a, r as PermissionResource)));
  return NAV.staff.filter((i) => !hidden.has(i.segment)).map((i) => i.segment);
};

describe("staff menu visibility by permission (#658)", () => {
  it("covers all six roles", () => {
    expect([...STAFF_ROLES].sort()).toEqual(["accountant", "branch_manager", "hr", "owner", "sales", "teacher"]);
  });

  for (const role of STAFF_ROLES) {
    it(`${role}: no visible item needs a permission the role lacks (own-scoped items are excluded in the layout)`, () => {
      const c = ctx(role);
      for (const seg of visible(role)) {
        const item = NAV.staff.find((i) => i.segment === seg)!;
        const needed = item.requires ?? staffSectionPermission(item.segment);
        if (needed) expect(can(c, needed.action, needed.resource), `${role} sees ${seg}`).toBe(true);
        // The page opened by an item that points elsewhere (the import entry) checks its own rule in the layout; the section it names must exist.
        const opened = staffSectionPermission(item.target ?? item.segment);
        if (opened && !item.target) expect(can(c, opened.action, opened.resource), `${role} sees ${seg}`).toBe(true);
      }
    });
  }

  it("shows Students, Teachers, Tuition and Calendar only to roles that read them", () => {
    const has = (role: StaffRole, seg: string) => visible(role).includes(seg);
    expect(has("hr", "students")).toBe(false);
    expect(has("teacher", "students")).toBe(false);
    expect(has("hr", "tuition")).toBe(false);
    expect(has("teacher", "tuition")).toBe(false);
    expect(has("accountant", "teachers")).toBe(false);
    expect(has("sales", "teachers")).toBe(false);
    expect(has("teacher", "teachers")).toBe(false);
    expect(has("teacher", "schedule")).toBe(false);
    expect(has("hr", "teachers")).toBe(true);
    expect(has("accountant", "tuition")).toBe(true);
    expect(has("sales", "students")).toBe(true);
    expect(has("owner", "schedule")).toBe(true);
  });

  it("leaves the import entries to the layout's placement rule (HR still reaches it under Teachers)", () => {
    for (const role of STAFF_ROLES) {
      for (const seg of ["students/import", "teachers/import", "tuition/import"]) expect(visible(role)).toContain(seg);
    }
  });
});
