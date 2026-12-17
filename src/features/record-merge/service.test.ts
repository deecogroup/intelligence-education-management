import { describe, expect, it } from "vitest";
import { STAFF_ROLES } from "@/db/schema";
import { can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { mapMergeError } from "./service";
import { mergeGuardiansSchema, mergeStudentsSchema, previewSchema } from "./form";

const BRANCH = "b1000000-0000-4000-8000-000000000001";
const OTHER = "b2000000-0000-4000-8000-000000000002";
const ctx = (role: PermissionContext["role"]): PermissionContext => ({ tenantId: "t", userId: "u", role, branchIds: [BRANCH] });
const forbidden = () => new ForbiddenError({ ctx: ctx("owner"), action: "write", resource: "record_merge", reason: "role" });
const pg = (code: string, constraint?: string, detail?: string) => Object.assign(new Error("db"), { code, constraint_name: constraint, detail });
const answer = (c: string, k?: string, d?: string) => {
  const r = mapMergeError(pg(c, k, d), forbidden);
  return r && !r.ok ? r.error : null;
};

describe("mapMergeError (database refusals as answers)", () => {
  it("42501 and a missing record throw the audited ForbiddenError, also when wrapped by drizzle", () => {
    expect(() => mapMergeError(pg("42501", "record_merge_role"), forbidden)).toThrow(ForbiddenError);
    expect(() => mapMergeError(pg("42501", "record_merge_forbidden"), forbidden)).toThrow(ForbiddenError);
    expect(() => mapMergeError(pg("42501"), forbidden)).toThrow(ForbiddenError);
    expect(() => mapMergeError(Object.assign(new Error("Failed query"), { cause: pg("42501") }), forbidden)).toThrow(ForbiddenError);
    expect(() => mapMergeError(pg("23514", "student_merge_not_found"), forbidden)).toThrow(ForbiddenError);
  });

  it("maps the stale, input and named block constraints to the codes the screen shows", () => {
    expect(answer("40001", "record_merge_stale")).toEqual({ code: "conflict.stale" });
    expect(answer("22023", "record_merge_input")).toEqual({ code: "validation.invalid" });
    expect(answer("23514", "student_merge_already_merged")).toEqual({ code: "record_merge.already_merged" });
    expect(answer("23514", "guardian_merge_already_merged")).toEqual({ code: "record_merge.already_merged" });
    expect(answer("23514", "student_merge_branch_mismatch")).toEqual({ code: "record_merge.branch_mismatch" });
    expect(answer("23514", "student_merge_same_class", "c1")).toEqual({ code: "record_merge.same_class", details: { classId: "c1" } });
    expect(answer("23514", "student_merge_both_referred")).toEqual({ code: "record_merge.both_referred" });
    expect(answer("23514", "student_merge_other_branch_rows")).toEqual({ code: "record_merge.other_branch_rows" });
    expect(answer("23514", "guardian_merge_other_branch_rows")).toEqual({ code: "record_merge.other_branch_rows" });
    expect(answer("23514", "guardian_merge_phone_choice")).toEqual({ code: "validation.invalid", fields: { phone: "record_merge.phone_required" } });
    for (const c of ["student_merged_target", "guardian_merged_target", "student_merged_final", "guardian_merged_final"]) {
      expect(answer("23514", c)?.code, c).toBe("record_merge.record_merged");
    }
  });

  it("an unknown error is left to the caller (null)", () => {
    expect(mapMergeError(pg("XX000"), forbidden)).toBeNull();
    expect(mapMergeError(pg("23514", "something_else"), forbidden)).toBeNull();
  });
});

describe("permission map for merging records (#171 AC4)", () => {
  it("owner and branch managers read and write; sales, accountants, HR and teachers never", () => {
    for (const action of ["read", "write"] as const) {
      expect(STAFF_ROLES.filter((r) => can(ctx(r), action, "record_merge", BRANCH))).toEqual(["owner", "branch_manager"]);
      for (const r of ["sales", "accountant", "hr", "teacher"] as const) expect(can(ctx(r), action, "record_merge"), r).toBe(false);
    }
  });

  it("a branch outside the user's own is refused for a branch manager", () => {
    expect(can(ctx("branch_manager"), "write", "record_merge", OTHER)).toBe(false);
  });
});

describe("merge input", () => {
  const A = "a1000000-0000-4000-8000-000000000001";
  const B = "a2000000-0000-4000-8000-000000000002";
  it("two different ids; versions are positive integers; only known fields with kept or merged", () => {
    expect(previewSchema.safeParse({ keptId: A, mergedId: B }).success).toBe(true);
    expect(previewSchema.safeParse({ keptId: A, mergedId: A }).success).toBe(false);
    expect(previewSchema.safeParse({ keptId: A, mergedId: "x" }).success).toBe(false);
    const base = { keptId: A, mergedId: B, keptVersion: 1, mergedVersion: 2 };
    expect(mergeStudentsSchema.safeParse({ ...base, choices: { school: "merged", status: "kept" } }).success).toBe(true);
    expect(mergeStudentsSchema.safeParse({ ...base, choices: { student_code: "merged" } }).success).toBe(false);
    expect(mergeStudentsSchema.safeParse({ ...base, choices: { school: "both" } }).success).toBe(false);
    expect(mergeStudentsSchema.safeParse({ ...base, keptVersion: 0, choices: {} }).success).toBe(false);
    expect(mergeGuardiansSchema.safeParse({ ...base, choices: { phone: "merged", email: "kept" } }).success).toBe(true);
    expect(mergeGuardiansSchema.safeParse({ ...base, choices: { school: "kept" } }).success).toBe(false);
  });
});
