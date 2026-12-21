import { describe, expect, it } from "vitest";
import { STAFF_ROLES } from "@/db/schema";
import { can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { mapDiscountError } from "./service";

const BRANCH = "b1000000-0000-4000-8000-000000000001";
const OTHER = "b2000000-0000-4000-8000-000000000002";
const ctx = (role: PermissionContext["role"]): PermissionContext => ({ tenantId: "t", userId: "u", role, branchIds: [BRANCH] });
const forbidden = () => new ForbiddenError({ ctx: ctx("owner"), action: "write", resource: "discount_requests", reason: "role" });
const pg = (code: string, constraint?: string, detail?: string) => Object.assign(new Error("db"), { code, constraint_name: constraint, detail });

describe("mapDiscountError (database refusals as answers)", () => {
  it("42501 throws the audited ForbiddenError, also when wrapped by drizzle", () => {
    expect(() => mapDiscountError(pg("42501", "discount_request_decide_role"), forbidden)).toThrow(ForbiddenError);
    expect(() => mapDiscountError(Object.assign(new Error("Failed query"), { cause: pg("42501") }), forbidden)).toThrow(ForbiddenError);
  });

  it("#488 and #489: self-approval and a closing outside the trigger are the audited 403, however they are wrapped", () => {
    for (const c of ["discount_request_self_approval", "discount_request_close_on_end"]) {
      expect(() => mapDiscountError(pg("42501", c), forbidden)).toThrow(ForbiddenError);
      expect(() => mapDiscountError(Object.assign(new Error("Failed query"), { cause: pg("42501", c) }), forbidden)).toThrow(ForbiddenError);
    }
  });

  it("maps the guard and function constraints to the codes the form shows", () => {
    const code = (c: string, k?: string, d?: string) => {
      const r = mapDiscountError(pg(c, k, d), forbidden);
      return r && !r.ok ? r.error : null;
    };
    expect(code("P0002", "discount_request_not_found")).toEqual({ code: "not_found" });
    expect(code("40001", "discount_request_stale")).toEqual({ code: "conflict.stale" });
    expect(code("23505", "enrolment_price_tenant_enrolment_revision_key")).toEqual({ code: "conflict.stale" });
    expect(code("23505", "discount_request_tenant_enrolment_pending_key")).toEqual({ code: "discount_request.already_pending" });
    expect(code("23514", "discount_request_no_price")).toEqual({ code: "discount_request.no_price" });
    expect(code("23514", "discount_request_exceeds_price", "agreed_price_vnd=1200000")).toEqual({
      code: "discount_request.exceeds_price",
      fields: { amountVnd: "discount_request.exceeds_price" },
      meta: { agreedPriceVnd: 1_200_000 },
    });
    expect(code("23514", "discount_request_decided_exceeds_requested")?.code).toBe("discount_request.exceeds_requested");
    expect(code("23514", "discount_request_enrolment_not_active")?.code).toBe("discount_request.enrolment_not_active");
    expect(code("23514", "discount_request_note_required")?.fields).toEqual({ note: "discount_request.note_required" });
    expect(code("23514", "discount_request_final")?.code).toBe("discount_request.final");
    expect(code("23514", "discount_request_reason_check")?.fields).toEqual({ reason: "validation.invalid" });
    expect(code("22023", "discount_request_input")?.code).toBe("validation.invalid");
  });

  it("an unknown error is left to the caller (null)", () => {
    expect(mapDiscountError(pg("XX000"), forbidden)).toBeNull();
    expect(mapDiscountError(pg("23514", "something_else"), forbidden)).toBeNull();
  });
});

describe("permission map for discount requests (#147 AC4, AC6)", () => {
  it("read: owner, branch manager, accountant, sales (own rows); HR and teachers never", () => {
    const readers = STAFF_ROLES.filter((r) => can(ctx(r), "read", "discount_requests", BRANCH));
    expect(readers).toEqual(["owner", "branch_manager", "accountant", "sales"]);
    for (const r of ["hr", "teacher"] as const) expect(can(ctx(r), "read", "discount_requests")).toBe(false);
  });

  it("propose (write): owner, branch manager and, when the center lists them, sales; the accountant, HR and teachers never", () => {
    expect(STAFF_ROLES.filter((r) => can(ctx(r), "write", "discount_requests", BRANCH))).toEqual(["owner", "branch_manager", "sales"]);
    // Sales only for their own enrolments: another salesperson's is refused (reason own).
    expect(can(ctx("sales"), "write", "discount_requests", BRANCH, { subjectUserId: "other" })).toBe(false);
    expect(can(ctx("sales"), "write", "discount_requests", BRANCH, { subjectUserId: "u" })).toBe(true);
    expect(can(ctx("sales"), "write", "discount_requests", BRANCH, { subjectUserId: null })).toBe(false);
  });

  it("decide: the owner, and a branch manager only when the setting allows it (the service reads it); nobody else", () => {
    expect(STAFF_ROLES.filter((r) => can(ctx(r), "write", "discount_decisions", BRANCH))).toEqual(["owner", "branch_manager"]);
  });

  it("branches outside the user's own are refused for every role but the owner's all-branch scope (owner branchIds hold them all)", () => {
    expect(can(ctx("branch_manager"), "write", "discount_requests", OTHER)).toBe(false);
    expect(can(ctx("accountant"), "read", "discount_requests", OTHER)).toBe(false);
  });
});
