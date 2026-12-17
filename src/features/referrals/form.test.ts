import { describe, expect, it } from "vitest";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { changeGuardianSchema, escapeLike, listReferralsSchema, recordReferralSchema, removeReferralSchema, searchReferrersSchema } from "./form";
import { mapReferralError } from "./service";

const ID = "0b9a6f0e-2f7a-4d55-9a57-3f0c1d2e4b6a";
const ctx = { tenantId: ID, userId: ID, role: "sales", branchIds: [ID] } as unknown as PermissionContext;

describe("referral input schemas", () => {
  it("accept the documented shapes and refuse unknown keys", () => {
    expect(listReferralsSchema.safeParse({}).success).toBe(true);
    expect(listReferralsSchema.safeParse({ branchId: ID, status: "rewarded", page: 2 }).success).toBe(true);
    expect(listReferralsSchema.safeParse({ status: "paid" }).success).toBe(false);
    expect(listReferralsSchema.safeParse({ page: 0 }).success).toBe(false);
    expect(listReferralsSchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(recordReferralSchema.safeParse({ studentId: ID, referringGuardianId: ID }).success).toBe(true);
    expect(recordReferralSchema.safeParse({ studentId: ID, referringGuardianId: ID, status: "rewarded" }).success).toBe(false);
    expect(changeGuardianSchema.safeParse({ referralId: ID, referringGuardianId: ID, version: 0 }).success).toBe(true);
    expect(removeReferralSchema.safeParse({ referralId: ID, version: -1 }).success).toBe(false);
  });

  it("the search needs two characters after trimming, and LIKE wildcards are escaped", () => {
    expect(searchReferrersSchema.safeParse({ studentId: ID, query: " a " }).success).toBe(false);
    expect(searchReferrersSchema.safeParse({ studentId: ID, query: " an " }).success).toBe(true);
    expect(escapeLike("50%_off\\")).toBe("50\\%\\_off\\\\");
  });
});

describe("mapReferralError (the contract's mapping table)", () => {
  const pg = (code: string, constraint?: string) => Object.assign(new Error("x"), { cause: { code, constraint_name: constraint } });
  const code = (e: unknown) => {
    const r = mapReferralError(e, ctx);
    return r && !r.ok ? r.error.code : r;
  };
  it("maps each database refusal to its answer", () => {
    expect(code(pg("23505", "referral_tenant_student_key"))).toBe("referral.already_recorded");
    expect(code(pg("23514", "referral_student_paid"))).toBe("referral.already_paid");
    expect(code(pg("23514", "referral_own_guardian"))).toBe("referral.own_guardian");
    expect(code(pg("23514", "referral_rewarded_final"))).toBe("referral.rewarded_final");
    expect(code(pg("23514", "referral_student_branch"))).toBe("validation.invalid");
    expect(code(pg("23503", "referral_lead_fk"))).toBe("validation.invalid");
    expect(mapReferralError(pg("23505", "other_key"), ctx)).toBeNull();
  });
  it("turns row security (42501) into an audited ForbiddenError", () => {
    expect(() => mapReferralError(pg("42501"), ctx)).toThrow(ForbiddenError);
  });
});
