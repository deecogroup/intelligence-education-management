import { type VndRoundingRule } from "@/lib/money/round";
import { proposeRefund, type RefundBasisInput, type RefundProposal } from "./refund-model";

// The transfer proposal, pure (issue #122 AC1; architecture.md "Migrated: transfers as of their
// date", builder contract 2). It is the refund model, not a second rule (defaults rows 11, 130,
// 134): proposeRefund with the transfer date as the effective date and the most the transfer may
// carry (app_transfer_carry_limit) as "paid".
//
// - `releasedVnd` of the refund proposal = the price released on the old enrolment (the unused
//   part: unused sessions x agreed price per session, or the unused days);
// - `amountVnd` = the money carried to the new enrolment: what was paid beyond the part still
//   owed, never below 0 and never more than the carry limit;
// - `sessionsLeft` = the sessions carried (null for a course sold by months).

export type TransferBasisInput = Omit<RefundBasisInput, "paidVnd" | "effectiveOn"> & {
  /** app_transfer_carry_limit(): the money the transfer may carry; null (not readable) = 0. */
  carryLimitVnd: number | null;
  transferOn: string;
};

export type TransferProposal = {
  basis: RefundProposal["basis"];
  sessionsPurchased: number | null;
  sessionsUsed: number | null;
  /** Sessions carried to the new enrolment (sessions courses), else null. */
  sessionsCarried: number | null;
  daysTotal: number | null;
  daysUsed: number | null;
  daysLeft: number | null;
  /** Part of the old agreed price no longer owed. */
  releasedVnd: number;
  /** Money carried to the new enrolment. */
  carriedVnd: number;
  /** The most the transfer may carry (the form caps the carried amount here). */
  carryLimitVnd: number;
};

export function proposeTransfer(input: TransferBasisInput, rule: VndRoundingRule): TransferProposal {
  const limit = Math.max(input.carryLimitVnd ?? 0, 0);
  const { carryLimitVnd: _limit, transferOn, ...basis } = input;
  void _limit;
  const p = proposeRefund({ ...basis, paidVnd: limit, effectiveOn: transferOn }, rule);
  return {
    basis: p.basis,
    sessionsPurchased: p.sessionsPurchased,
    sessionsUsed: p.sessionsUsed,
    sessionsCarried: p.sessionsLeft,
    daysTotal: p.daysTotal,
    daysUsed: p.daysUsed,
    daysLeft: p.daysLeft,
    releasedVnd: p.releasedVnd,
    carriedVnd: p.amountVnd,
    carryLimitVnd: limit,
  };
}

export { transferBalances } from "./transfer-balances";
