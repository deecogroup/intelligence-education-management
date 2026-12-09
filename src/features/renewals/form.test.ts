import { describe, expect, it } from "vitest";
import { contactLimit, deleteRenewalRuleSchema, fieldErrors, linkRenewalSchema, markLostSchema, recordContactSchema, saveRenewalRuleSchema, updateRenewalSchema } from "./form";

const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const ID2 = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";

describe("renewal action schemas (#127)", () => {
  it("normalises notes: trimmed, NFC, whitespace collapsed, empty means absent", () => {
    const r = recordContactSchema.parse({ renewalId: ID, version: "3", note: "  Gọi   lại\n tuần sau  " });
    expect(r.version).toBe(3);
    expect(r.note).toBe("Gọi lại tuần sau");
    expect(recordContactSchema.parse({ renewalId: ID, version: 1, note: "   " }).note).toBeUndefined();
    expect(recordContactSchema.safeParse({ renewalId: ID, version: 1, note: "x".repeat(1001) }).success).toBe(false);
  });

  it("refuses unknown keys and a bad id (strict objects)", () => {
    expect(recordContactSchema.safeParse({ renewalId: ID, version: 1, status: "lost" }).success).toBe(false);
    expect(linkRenewalSchema.safeParse({ renewalId: "nope", version: 1, enrolmentId: ID }).success).toBe(false);
  });

  it("a leaving reason is required and must be one of the six", () => {
    for (const reason of [undefined, "", "bored"]) {
      const r = markLostSchema.safeParse({ renewalId: ID, version: 1, reason });
      expect(r.success).toBe(false);
      if (!r.success) expect(fieldErrors(r.error).reason).toBe("renewals.lost_reason_required");
    }
    for (const reason of ["finished", "moved", "unhappy", "price", "schedule", "other"]) {
      expect(markLostSchema.safeParse({ renewalId: ID, version: 1, reason }).success).toBe(true);
    }
  });

  it("the contact limit is five minutes ahead", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(contactLimit(now).toISOString()).toBe("2026-01-01T00:05:00.000Z");
  });

  it("an update names a renewal and may clear a field with null", () => {
    const r = updateRenewalSchema.parse({ renewalId: ID, version: 2, nextCourseId: null });
    expect(r.nextCourseId).toBeNull();
    expect(r.salespersonUserId).toBeUndefined();
  });

  it("the rule schema takes numbers or nothing, distinct branches and rejects out-of-range values", () => {
    const ok = saveRenewalRuleSchema.parse({ courseId: ID, branchIds: [ID, ID2], daysBeforeEnd: 14, sessionsLeftThreshold: null });
    expect(ok.daysBeforeEnd).toBe(14);
    expect(ok.sessionsLeftThreshold).toBeNull();
    expect(ok.nextCourseId).toBeNull();
    expect(saveRenewalRuleSchema.safeParse({ courseId: ID, branchIds: [ID, ID] }).success).toBe(false);
    expect(saveRenewalRuleSchema.safeParse({ courseId: ID, branchIds: [] }).success).toBe(false);
    expect(saveRenewalRuleSchema.safeParse({ courseId: ID, branchIds: [ID], daysBeforeEnd: 0 }).success).toBe(false);
    expect(saveRenewalRuleSchema.safeParse({ courseId: ID, branchIds: [ID], daysBeforeEnd: 366 }).success).toBe(false);
    expect(saveRenewalRuleSchema.safeParse({ courseId: ID, branchIds: [ID], sessionsLeftThreshold: 201 }).success).toBe(false);
    expect(saveRenewalRuleSchema.safeParse({ courseId: ID, branchIds: [ID], sessionsLeftThreshold: 1.5 }).success).toBe(false);
    expect(deleteRenewalRuleSchema.safeParse({ courseId: ID, branchId: ID2, version: 1 }).success).toBe(true);
  });
});
