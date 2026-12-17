// Manual discounts (issue #147, slice D; architecture.md "Migrated: manual discounts"). Types shared by the
// service, the actions and the screens. Amounts are whole VND (integers); times are ISO UTC strings.
import type { DiscountRequestStatus } from "@/db";

export type { DiscountRequestStatus };

export type DiscountRequestItem = {
  id: string;
  enrolmentId: string;
  branchId: string;
  branchName: string;
  studentId: string;
  studentName: string;
  courseName: string;
  requestedAmountVnd: number;
  /** Staff-only free text: never in the audit log, the portal or a message. */
  reason: string;
  proposedBy: { id: string; name: string };
  proposedAt: string;
  status: DiscountRequestStatus;
  decidedAmountVnd: number | null;
  decisionNote: string | null;
  decidedBy: { id: string; name: string } | null;
  decidedAt: string | null;
  priceRevision: number | null;
  /** The enrolment's current price, for the decision screen; null without a price. */
  currentAgreedPriceVnd: number | null;
  /** The caller may approve or decline this pending request (role and, for a branch manager, the amount setting). */
  canDecide: boolean;
  /** The caller may withdraw this pending request (the proposer or the owner). */
  canWithdraw: boolean;
  version: number;
};

export const MAX_DISCOUNT_REQUESTS_PAGE = 50;

/** Longest reason or decision note, in characters (= SALES_NOTE_MAX, kept equal by form.test.ts; the client form imports this, not the schema). */
export const DISCOUNT_TEXT_MAX = 500;
