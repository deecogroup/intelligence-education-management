import type { BillingUnit } from "@/db";
import { roundVnd, type VndRoundingRule } from "@/lib/money/round";
import { accruedDays, dayNumber, earnedToDate, type EarnedTuitionInput } from "./earned-tuition-model";

// The refund proposal, pure (issue #121 AC1; defaults rows 11, 33 and 130; architecture.md
// "Migrated: refunds, transfers, pauses and follow-up tasks": "how these figures are proposed is
// TypeScript"). The database only caps the figures (money <= paid, released <= due); this file
// proposes them and staff may change them. Every amount is whole VND; products are bigint.
//
// Two amounts per refund (see the money rule in architecture.md):
// - released: the part of the agreed price no longer owed = the value of the unused part;
// - amount: the money paid back = what the student paid beyond the part still owed, never
//   negative and never more than was paid:  clamp(paid - (due - released), 0, paid).
// By sessions: unused sessions x agreed price per session, rounded per row 33 (sessions already
// returned by an earlier partial refund are not offered twice). By months: the price of the
// unused days, from the earned-tuition model (row 127: days spread evenly, paused days earn
// nothing).

export type RefundBasisInput = {
  billingUnit: BillingUnit;
  startDate: string;
  /** Current agreed price; null = no price (no proposal). */
  agreedPriceVnd: number | null;
  sessionsPurchased: number | null;
  /** Days of a course sold by months (start date to start date + months). */
  periodDays: number | null;
  /** Active pauses, both days included. */
  pauses: { startsOn: string; endsOn: string }[];
  /** Attended sessions (present, late, unexcused absent) before the effective date. */
  attended: number;
  /** Make-up credits that expired unused before the effective date. */
  expiredCredits: number;
  /** paid_vnd of the money rule (payments - approved refunds - carried out + carried in). */
  paidVnd: number;
  /** price_released_vnd of approved refunds and transfers out so far. */
  releasedVnd: number;
  /** Sessions given back by earlier approved refunds. */
  sessionsReturnedBefore: number;
  /** First day nothing more is earned. */
  effectiveOn: string;
};

export type RefundProposal = {
  /** `manual`: no price or no course size, staff type both amounts. */
  basis: "sessions" | "months" | "manual";
  sessionsPurchased: number | null;
  sessionsUsed: number | null;
  /** Sessions still to give back (sessions courses), else null. */
  sessionsLeft: number | null;
  daysTotal: number | null;
  daysUsed: number | null;
  daysLeft: number | null;
  /** Part of the price no longer owed. */
  releasedVnd: number;
  /** Money to pay back. */
  amountVnd: number;
};

const isoDay = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** What to pay back, given what is paid and what stays owed after the release. */
export function proposedMoney(paidVnd: number, dueVnd: number, releasedVnd: number): number {
  const paid = Math.max(paidVnd, 0);
  return Math.min(paid, Math.max(paid - (dueVnd - releasedVnd), 0));
}

const MANUAL: RefundProposal = {
  basis: "manual",
  sessionsPurchased: null,
  sessionsUsed: null,
  sessionsLeft: null,
  daysTotal: null,
  daysUsed: null,
  daysLeft: null,
  releasedVnd: 0,
  amountVnd: 0,
};

export function proposeRefund(input: RefundBasisInput, rule: VndRoundingRule): RefundProposal {
  const price = input.agreedPriceVnd;
  if (price === null) return { ...MANUAL, sessionsPurchased: input.sessionsPurchased };
  const due = Math.max(price - input.releasedVnd, 0);

  if (input.billingUnit === "sessions") {
    const purchased = input.sessionsPurchased;
    if (purchased === null || purchased <= 0) return MANUAL;
    const used = Math.min(input.attended + input.expiredCredits, purchased);
    const left = Math.max(purchased - used - input.sessionsReturnedBefore, 0);
    const unused = Math.min(roundVnd(BigInt(price) * BigInt(left), BigInt(purchased), rule), due);
    return {
      basis: "sessions",
      sessionsPurchased: purchased,
      sessionsUsed: used,
      sessionsLeft: left,
      daysTotal: null,
      daysUsed: null,
      daysLeft: null,
      releasedVnd: unused,
      amountVnd: proposedMoney(input.paidVnd, due, unused),
    };
  }

  const total = input.periodDays;
  if (total === null || total <= 0) return MANUAL;
  const asOf = isoDay(dayNumber(input.effectiveOn) - 1);
  const earned =
    earnedToDate(
      {
        enrolmentId: "",
        branchId: "",
        studentId: "",
        courseId: "",
        enrolmentStatus: "active",
        billingUnit: "months",
        startDate: input.startDate,
        agreedPriceVnd: price,
        sessionsPurchased: null,
        periodDays: total,
        pauses: input.pauses,
        endOn: null,
        endReason: null,
        open: { asOf, attended: 0, expiredCredits: 0, paidVnd: 0, releasedVnd: input.releasedVnd },
        close: { asOf, attended: 0, expiredCredits: 0, paidVnd: 0, releasedVnd: input.releasedVnd },
      } satisfies EarnedTuitionInput,
      { asOf, attended: 0, expiredCredits: 0, paidVnd: 0, releasedVnd: input.releasedVnd },
      rule,
    ) ?? 0;
  const used = Math.min(accruedDays(input.startDate, dayNumber(asOf), input.pauses), total);
  const unused = Math.max(due - earned, 0);
  return {
    basis: "months",
    sessionsPurchased: null,
    sessionsUsed: null,
    sessionsLeft: null,
    daysTotal: total,
    daysUsed: used,
    daysLeft: total - used,
    releasedVnd: unused,
    amountVnd: proposedMoney(input.paidVnd, due, unused),
  };
}
