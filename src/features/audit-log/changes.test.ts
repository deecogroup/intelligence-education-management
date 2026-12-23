import { describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, AUDIT_RESTRICTED_ACTIONS, auditActionCategory } from "@/lib/audit/actions";
import type { PermissionContext } from "@/lib/permissions/map";
import type { StaffRole } from "@/db/schema";
import vi from "../../../messages/vi.json";
import { isSupportSetting, SETTING_KEYS } from "@/lib/settings/registry";
import { fieldRank, orderChanges, auditActorOf, canReadAuditFamily, changesFor, extractChanges, kindOf, valueLabelNamespace } from "./changes";

const X = "0a1b2c3d-1111-4222-8333-444455556666";
const Y = "0a1b2c3d-1111-4222-8333-444455556667";
const ctx = (role: StaffRole, branchIds = [X]): PermissionContext => ({ tenantId: "t", userId: "u", role, branchIds });

describe("old and new values (AC2)", () => {
  it("pairs oldX with newX and previousX with x", () => {
    expect(extractChanges({ oldFeeVnd: 1_000_000, newFeeVnd: 1_200_000, previousStatus: "draft", status: "active", courseId: X })).toEqual([
      { field: "feeVnd", before: 1_000_000, after: 1_200_000, kind: "money" },
      { field: "status", before: "draft", after: "active", kind: "plain" },
    ]);
  });

  it("names a setting change by the setting key, and keeps a null old value", () => {
    expect(extractChanges({ setting: "schedule.travel_buffer_minutes", oldValue: null, newValue: 45, wasDefault: true, isDefault: false })).toEqual([
      { field: "schedule.travel_buffer_minutes", before: null, after: 45, kind: "plain" },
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

describe("kinds of value", () => {
  it("marks instants and days by what the values are, money by the name", () => {
    expect(kindOf("startsAt", "2026-12-08T03:00:00.000Z", "2026-12-08T05:00:00Z")).toBe("instant");
    expect(kindOf("effectiveFrom", "2026-12-01", "2026-12-08")).toBe("date");
    expect(kindOf("feeVnd", 1, 2)).toBe("money");
    expect(kindOf("status", "draft", "active")).toBe("plain");
    expect(kindOf("note", "2026-12-08T03:00:00Z", "free text")).toBe("plain");
  });

  it("gives times of a moved session the instant kind and leaves out ids", () => {
    const changes = extractChanges({
      previousStartsAt: "2026-12-08T03:00:00.000Z",
      startsAt: "2026-12-09T05:00:00.000Z",
      previousRoomId: X,
      roomId: Y,
      newTeacherId: Y,
    });
    expect(changes).toEqual([
      { field: "startsAt", before: "2026-12-08T03:00:00.000Z", after: "2026-12-09T05:00:00.000Z", kind: "instant" },
    ]);
  });

  describe("phone and status pairs as the writers store them", () => {
    it("student.updated with a phone change pairs previousMasked with currentMasked", () => {
      expect(extractChanges({ fields: ["phone"], previousMasked: "090****123", currentMasked: "090****456" })).toEqual([
        { field: "masked", before: "090****123", after: "090****456", kind: "plain" },
      ]);
    });
    it("student.updated with no phone change shows no phone line", () => {
      expect(extractChanges({ fields: ["fullName"], previousMasked: null, currentMasked: null })).toEqual([]);
    });
    it("shows a phone that was added or removed", () => {
      expect(extractChanges({ previousMasked: null, currentMasked: "090****456" })).toEqual([{ field: "masked", before: null, after: "090****456", kind: "plain" }]);
      expect(extractChanges({ previousMasked: "090****123", currentMasked: null })).toEqual([{ field: "masked", before: "090****123", after: null, kind: "plain" }]);
    });
    it("student.updated with a status and recipient change", () => {
      const changes = extractChanges({
        fields: ["status", "messageRecipient"],
        previousMasked: null,
        currentMasked: null,
        statusFrom: "enrolled",
        statusTo: "left",
        recipientFrom: "parent",
        recipientTo: "both",
      });
      expect(changes).toEqual([
        { field: "status", before: "enrolled", after: "left", kind: "plain" },
        { field: "recipient", before: "parent", after: "both", kind: "plain" },
      ]);
    });
    it("student left (refunds service) shows only the status", () => {
      expect(
        extractChanges({ fields: ["status", "leavingReason", "leavingNote"], previousMasked: null, currentMasked: null, statusFrom: "enrolled", statusTo: "left" }),
      ).toEqual([{ field: "status", before: "enrolled", after: "left", kind: "plain" }]);
    });
    it("portal.phone_moved pairs previousMasked with recipientMasked", () => {
      expect(extractChanges({ method: "zalo", previousMasked: "090****123", recipientMasked: "091****456" })).toEqual([
        { field: "masked", before: "090****123", after: "091****456", kind: "plain" },
      ]);
    });
    it("portal.account_detached keeps a lone previousMasked", () => {
      expect(extractChanges({ previousMasked: "090****123" })).toEqual([{ field: "masked", before: "090****123", after: null, kind: "plain" }]);
    });
    it("promotion validFrom/validTo is a range, not a change", () => {
      const changes = extractChanges({ status: "draft", kind: "voucher", validFrom: "2026-12-01", validTo: "2026-12-31", version: 1 });
      expect(changes.map((c) => c.field)).not.toContain("valid");
      expect(changes).toEqual([]);
    });
    it("ledger.exported dueFrom/dueTo is a range, not a change", () => {
      const changes = extractChanges({ dueFrom: "2026-11-01", dueTo: "2026-11-30", rowCount: 12 });
      expect(changes.map((c) => c.field)).not.toContain("due");
      expect(changes).toEqual([]);
    });
    it("labels student status and recipient values", () => {
      expect(valueLabelNamespace("student", "status")).toBe("students.status");
      expect(valueLabelNamespace("student", "recipient")).toBe("students.profile.messageRecipient");
    });
  });

  it("finds the label table of a status-like value, or none", () => {
    expect(valueLabelNamespace("attendance", "status")).toBe("attendance.status");
    expect(valueLabelNamespace("pay_rate", "unit")).toBe("payRates.units");
    expect(valueLabelNamespace("tenant_setting", "value")).toBeNull();
  });
});

describe("actors", () => {
  const base = { actor_user_id: null, actor_name: null, action: "room.updated", entity_type: "room" };
  it("shows family members in the portal as the portal, never as a deleted account", () => {
    expect(auditActorOf({ ...base, actor_type: "anonymous", action: "portal.sign_in", entity_type: "portal_account" })).toEqual({ type: "portal" });
    expect(auditActorOf({ ...base, actor_type: "anonymous" })).toEqual({ type: "anonymous" });
    expect(auditActorOf({ ...base, actor_type: "user", actor_user_id: X, actor_name: "A" })).toEqual({ type: "user", userId: X, name: "A" });
    expect(auditActorOf({ ...base, actor_type: "platform" })).toEqual({ type: "platform" });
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

describe("field order", () => {
  it("puts start before end, and keeps the stored order otherwise", () => {
    expect(extractChanges({ oldEndsAt: "a", newEndsAt: "b", oldStartsAt: "c", newStartsAt: "d", oldNote: "x", newNote: "y" }).map((c) => c.field)).toEqual(["startsAt", "note", "endsAt"]);
    expect(orderChanges([{ field: "toMonth" }, { field: "effectiveFrom" }, { field: "b" }, { field: "a" }].map((f) => ({ ...f, before: null, after: null, kind: "plain" as const }))).map((c) => c.field)).toEqual(["effectiveFrom", "b", "a", "toMonth"]);
    expect([fieldRank("startsAt"), fieldRank("status"), fieldRank("endsAt")]).toEqual([0, 1, 2]);
  });
});

describe("setting labels in the viewer", () => {
  it("every setting key the owner can change has a Vietnamese label", () => {
    // next-intl splits a key at every dot, so a three-part key (alerts.behind_target.enabled, #161) is nested.
    const at = (path: string[]) => path.reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), vi.centerRules) as { label?: string } | undefined;
    // Support-only settings (#575) are never saved through the app, so no entry names them.
    for (const key of SETTING_KEYS.filter((k) => !isSupportSetting(k))) {
      expect(at(key.split("."))?.label, key).toBeTruthy();
    }
  });
  it("has a fallback label for unknown settings", () => {
    expect(vi.auditLog.fields.otherSetting).toBe("Cài đặt khác");
  });
});
