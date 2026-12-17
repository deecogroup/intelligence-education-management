// Referrals (issue #149; architecture.md "Migrated: referral rewards"). Types shared by the service, the
// server actions and the screens. No I/O: safe to import from client components.
import { REFERRAL_REWARD_KINDS, REFERRAL_STATUSES, type ReferralRewardKind, type ReferralStatus } from "@/db/schema";

export { REFERRAL_REWARD_KINDS, REFERRAL_STATUSES };
export type { ReferralRewardKind, ReferralStatus };

export type ReferralReward = {
  kind: ReferralRewardKind;
  /** Discount only. */
  valueVnd: number | null;
  /** Discount only. */
  voucherId: string | null;
  /** Discount only, read from the voucher under row security (tuition readers). */
  voucherCode: string | null;
  /** yyyy-MM-dd. */
  voucherExpiresOn: string | null;
  /** used_count >= usage_limit. */
  voucherUsed: boolean | null;
  /** ISO UTC. */
  rewardedAt: string;
};

export type ReferralItem = {
  id: string;
  branchId: string;
  branchName: string;
  status: ReferralStatus;
  version: number;
  referredStudent: { id: string; fullName: string; studentCode: string };
  /** `fullName` null: a family the caller cannot see (it has no student at the caller's branches). */
  referrer: { guardianId: string; fullName: string | null };
  /** Null while the referral is only recorded. */
  reward: ReferralReward | null;
  taskId: string | null;
  taskAssigneeName: string | null;
  /** ISO UTC. */
  createdAt: string;
  canChangeGuardian: boolean;
  canRemove: boolean;
};

export type ReferralListInput = { branchId?: string; status?: ReferralStatus; page?: number };

export type ReferralListScreen = {
  items: ReferralItem[];
  total: number;
  page: number;
  pageSize: number;
  branches: { id: string; name: string }[];
};

export type LeadReferral = {
  referral: ReferralItem | null;
  /** The viewer may record one here: a writer of the branch, none recorded yet, no payment yet. */
  canRecord: boolean;
  studentHasPaid: boolean;
};

export type ReferrerOption = {
  guardianId: string;
  fullName: string;
  /** Names only where the caller may see the student; the code always. */
  children: { fullName: string | null; studentCode: string }[];
};

/** Referrals per page of the list. */
export const REFERRAL_PAGE_SIZE = 50;
