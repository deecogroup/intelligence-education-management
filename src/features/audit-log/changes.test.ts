import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_RESTRICTED_ACTIONS, auditActionCategory } from "@/lib/audit/actions";
import type { PermissionContext } from "@/lib/permissions/map";
import type { StaffRole } from "@/db/schema";
import { canReadAuditFamily, changesFor, extractChanges } from "./changes";

const X = "0a1b2c3d-1111-4222-8333-444455556666";
const Y = "0a1b2c3d-1111-4222-8333-444455556667";
const ctx = (role: StaffRole, branchIds = [X]): PermissionContext => ({ tenantId: "t", userId: "u", role, branchIds });

describe("old and new values (AC2)", () => {
  it("pairs oldX with newX and previousX with x", () => {
    expect(extractChanges({ oldFeeVnd: 1_000_000, newFeeVnd: 1_200_000, previousStatus: "draft", status: "active", courseId: X })).toEqual([
      { field: "feeVnd", before: 1_000_000, after: 1_200_000, money: true },
      { field: "status", before: "draft", after: "active", money: false },
    ]);
  });

  it("names a setting change by the setting key, and keeps a null old value", () => {
    expect(extractChanges({ setting: "schedule.travel_buffer_minutes", oldValue: null, newValue: 45, wasDefault: true, isDefault: false })).toEqual([
      { field: "schedule.travel_buffer_minutes", before: null, after: 45, money: false },
    ]);
  });

  it("returns nothing when there is no data, or no pair", () => {
    expect(extractChanges(null)).toEqual([]);
    expect(extractChanges({ courseId: X, count: 3 })).toEqual([]);
  });

  it("shortens long text and flattens objects to text", () => {
    const [c] = extractChanges({ oldNote: "x".repeat(500), newNote: { a: 1 } });
    expect(typeof c.before === "string" && c.before.length).toBe(201);
    expect(c.after).toBe('{"a":1}');
  });
});

describe("masking of restricted values (AC2)", () => {
  const fee = { oldFeeVnd: 1_000_000, newFeeVnd: 1_200_000 };

  it("shows tuition values to the tuition readers and hides them from the others", () => {
    expect(changesFor(ctx("owner", [X, Y]), "course.fee_changed", fee, null)).toMatchObject({ masked: false, restricted: "tuition" });
    expect(changesFor(ctx("owner", [X, Y]), "course.fee_changed", fee, null).changes).toHaveLength(1);
    expect(changesFor(ctx("accountant"), "course.fee_changed", fee, X).changes).toHaveLength(1);
    for (const role of ["hr", "teacher"] as const) {
      expect(changesFor(ctx(role), "course.fee_changed", fee, X)).toEqual({ changes: [], masked: true, restricted: "tuition" });
    }
    // A branch the reader does not work at.
    expect(changesFor(ctx("accountant"), "course.fee_changed", fee, Y)).toEqual({ changes: [], masked: true, restricted: "tuition" });
  });

  it("follows each family's own resource: pay for HR, commission not for HR, promotion for the owner only", () => {
    const pay = { previousAmountVnd: 100_000, amountVnd: 120_000 };
    expect(changesFor(ctx("hr"), "pay_rate.changed", pay, X).masked).toBe(false);
    expect(changesFor(ctx("sales"), "pay_rate.changed", pay, X).masked).toBe(true);
    expect(changesFor(ctx("hr"), "sales_target.set", { previousRevenueTargetVnd: 1, revenueTargetVnd: 2 }, X).masked).toBe(true);
    expect(changesFor(ctx("accountant"), "sales_target.set", { previousRevenueTargetVnd: 1, revenueTargetVnd: 2 }, X).masked).toBe(false);
    const promo = { previousStatus: "draft", status: "active" };
    expect(changesFor(ctx("owner", [X, Y]), "promotion.activated", promo, null).masked).toBe(false);
    expect(changesFor(ctx("branch_manager"), "promotion.activated", promo, X).masked).toBe(true);
  });

  it("does not mask unrestricted actions, and masks nothing when there are no values", () => {
    expect(changesFor(ctx("hr"), "setting.changed", { setting: "a.b", oldValue: 1, newValue: 2 }, null).changes).toHaveLength(1);
    expect(changesFor(ctx("hr"), "payment.recorded", { enrolmentId: X }, X)).toEqual({ changes: [], masked: false, restricted: "tuition" });
  });

  it("decides every family for every restricted action without throwing", () => {
    for (const action of AUDIT_ACTIONS) {
      const family = auditActionCategory(action);
      if (family) expect(typeof canReadAuditFamily(ctx("owner", [X, Y]), family, null)).toBe("boolean");
    }
    expect(Object.keys(AUDIT_RESTRICTED_ACTIONS).length).toBeGreaterThan(0);
  });
});
