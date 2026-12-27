import { describe, expect, it } from "vitest";
import type { ImportKind, StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { authorizeImportAnywhere, authorizeImportKindSync } from "./rights";

const ctx = (role: StaffRole): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds: ["b1"] });
const entity = { type: "import_job" } as const;
const allowed = (role: StaffRole, kind: ImportKind, branch = "b1") => {
  try {
    authorizeImportKindSync(ctx(role), "write", kind, branch, entity);
    return true;
  } catch (e) {
    if (e instanceof ForbiddenError) return false;
    throw e;
  }
};

describe("import rights for teachers, rooms and classes (#177)", () => {
  it("follows the table of ADR 0022 section 9", () => {
    const table: Record<string, StaffRole[]> = {
      teachers: ["owner", "branch_manager", "hr"],
      rooms: ["owner", "branch_manager"],
      classes: ["owner", "branch_manager", "sales"],
    };
    const roles: StaffRole[] = ["owner", "branch_manager", "hr", "sales", "accountant", "teacher"];
    for (const [kind, yes] of Object.entries(table)) {
      for (const role of roles) expect(allowed(role, kind as ImportKind), `${role} ${kind}`).toBe(yes.includes(role));
    }
  });
  it("a manager only for their branches", () => {
    expect(allowed("branch_manager", "rooms", "b2")).toBe(false);
  });
  it("admits HR before the kind is known, but not the teacher role", () => {
    expect(() => authorizeImportAnywhere(ctx("hr"), "write", entity)).not.toThrow();
    expect(() => authorizeImportAnywhere(ctx("teacher"), "write", entity)).toThrow(ForbiddenError);
  });
  it("HR still may not import students, enrolments, syllabi or payments", () => {
    for (const kind of ["students", "enrolments", "syllabus", "payments"] as const) expect(allowed("hr", kind)).toBe(false);
  });
});
