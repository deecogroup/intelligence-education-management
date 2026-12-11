import { describe, expect, it } from "vitest";
import type { VndRoundingRule } from "@/lib/money/round";
import { proposeRefund } from "./refund-model";
import { proposeTransfer, transferBalances, type TransferBasisInput } from "./transfer-model";

const NEAREST: VndRoundingRule = { unitVnd: 1, mode: "nearest" };
const base: TransferBasisInput = {
  billingUnit: "sessions",
  startDate: "2026-09-01",
  agreedPriceVnd: 2_000_000,
  sessionsPurchased: 20,
  periodDays: null,
  pauses: [],
  attended: 8,
  expiredCredits: 0,
  releasedVnd: 0,
  sessionsReturnedBefore: 0,
  carryLimitVnd: 2_000_000,
  transferOn: "2026-11-01",
};

describe("proposeTransfer is the refund model fed with the carry limit (issue #122; defaults rows 11, 130, 134)", () => {
  it("maps released -> price released, money -> carried, sessions left -> sessions carried", () => {
    const p = proposeTransfer(base, NEAREST);
    expect(p).toMatchObject({ basis: "sessions", sessionsPurchased: 20, sessionsUsed: 8, sessionsCarried: 12, releasedVnd: 1_200_000, carriedVnd: 1_200_000, carryLimitVnd: 2_000_000 });
  });

  it("agrees with proposeRefund for the same inputs, whatever they are", () => {
    for (const attended of [0, 5, 20]) {
      for (const limit of [0, 700_000, 2_000_000]) {
        const t = proposeTransfer({ ...base, attended, carryLimitVnd: limit }, NEAREST);
        const { carryLimitVnd, transferOn, ...rest } = { ...base, attended, carryLimitVnd: limit };
        const r = proposeRefund({ ...rest, paidVnd: carryLimitVnd, effectiveOn: transferOn }, NEAREST);
        expect(t.releasedVnd).toBe(r.releasedVnd);
        expect(t.carriedVnd).toBe(r.amountVnd);
        expect(t.sessionsCarried).toBe(r.sessionsLeft);
      }
    }
  });

  it("never carries more than the limit, and carries what was paid beyond the part still owed", () => {
    // Paid (limit) 1 000 000 of 2 000 000: the used part (800 000) is owed, so 200 000 can move.
    expect(proposeTransfer({ ...base, carryLimitVnd: 1_000_000 }, NEAREST)).toMatchObject({ releasedVnd: 1_200_000, carriedVnd: 200_000 });
    // Paid less than the used part: nothing carried, the unused part is still released.
    expect(proposeTransfer({ ...base, carryLimitVnd: 500_000 }, NEAREST)).toMatchObject({ releasedVnd: 1_200_000, carriedVnd: 0 });
    expect(proposeTransfer({ ...base, carryLimitVnd: 0 }, NEAREST).carriedVnd).toBe(0);
  });

  it("a limit that cannot be read counts as 0; a negative one too", () => {
    expect(proposeTransfer({ ...base, carryLimitVnd: null }, NEAREST)).toMatchObject({ carriedVnd: 0, carryLimitVnd: 0 });
    expect(proposeTransfer({ ...base, carryLimitVnd: -5 }, NEAREST)).toMatchObject({ carriedVnd: 0, carryLimitVnd: 0 });
  });

  it("without a price staff type both figures (manual)", () => {
    expect(proposeTransfer({ ...base, agreedPriceVnd: null }, NEAREST)).toMatchObject({ basis: "manual", releasedVnd: 0, carriedVnd: 0, sessionsCarried: null });
  });

  it("a course sold by months gives days, no sessions carried", () => {
    const p = proposeTransfer(
      { ...base, billingUnit: "months", sessionsPurchased: null, periodDays: 90, startDate: "2026-10-01", attended: 0, carryLimitVnd: 2_000_000, transferOn: "2026-10-31" },
      NEAREST,
    );
    expect(p).toMatchObject({ basis: "months", sessionsCarried: null, daysTotal: 90, daysUsed: 30, daysLeft: 60, releasedVnd: 1_333_333 });
  });

  it("sessions returned by an earlier refund are not carried twice", () => {
    expect(proposeTransfer({ ...base, sessionsReturnedBefore: 4 }, NEAREST).sessionsCarried).toBe(8);
  });
});

describe("transferBalances (the preview of from_balance_vnd and to_balance_vnd)", () => {
  it("a fully settled transfer leaves the old enrolment at 0", () => {
    // due 2 000 000, paid 2 000 000, release 1 200 000, carry 1 200 000: 2 000 000 - 1 200 000 - 800 000 = 0.
    expect(transferBalances({ dueVnd: 2_000_000, paidVnd: 2_000_000, releasedVnd: 1_200_000, carriedVnd: 1_200_000, newPriceVnd: 3_000_000 })).toEqual({ fromBalanceVnd: 0, toBalanceVnd: 1_800_000 });
  });
  it("negative to-balance is a credit on the new enrolment", () => {
    expect(transferBalances({ dueVnd: 2_000_000, paidVnd: 2_000_000, releasedVnd: 1_200_000, carriedVnd: 1_200_000, newPriceVnd: 1_000_000 }).toBalanceVnd).toBe(-200_000);
  });
  it("carrying less than proposed leaves the old enrolment in credit; releasing less leaves it owing", () => {
    expect(transferBalances({ dueVnd: 2_000_000, paidVnd: 2_000_000, releasedVnd: 1_200_000, carriedVnd: 1_000_000, newPriceVnd: 3_000_000 }).fromBalanceVnd).toBe(-200_000);
    expect(transferBalances({ dueVnd: 2_000_000, paidVnd: 2_000_000, releasedVnd: 1_000_000, carriedVnd: 1_200_000, newPriceVnd: 3_000_000 }).fromBalanceVnd).toBe(200_000);
  });
  it("without a price there is no balance", () => {
    expect(transferBalances({ dueVnd: null, paidVnd: 0, releasedVnd: 0, carriedVnd: 0, newPriceVnd: null })).toEqual({ fromBalanceVnd: null, toBalanceVnd: null });
  });
});
