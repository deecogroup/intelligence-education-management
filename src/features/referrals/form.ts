// Referrals (issue #149): input schemas of the server actions. No I/O: shared by the service and the screens.
import { z } from "zod";
import { REFERRAL_STATUSES } from "@/db/schema";

const MAX_PAGE = 10_000;

export const listReferralsSchema = z.strictObject({
  branchId: z.uuid().optional(),
  status: z.enum(REFERRAL_STATUSES).optional(),
  page: z.int().min(1).max(MAX_PAGE).optional(),
});

export const searchReferrersSchema = z.strictObject({
  studentId: z.uuid(),
  query: z.string().trim().min(2, "validation.invalid").max(100, "validation.too_long"),
});

export const recordReferralSchema = z.strictObject({ studentId: z.uuid(), referringGuardianId: z.uuid() });

export const changeGuardianSchema = z.strictObject({ referralId: z.uuid(), referringGuardianId: z.uuid(), version: z.int().min(0) });

export const removeReferralSchema = z.strictObject({ referralId: z.uuid(), version: z.int().min(0) });

/** Escapes the LIKE wildcards of a typed name (`\`, `%`, `_`). */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);
