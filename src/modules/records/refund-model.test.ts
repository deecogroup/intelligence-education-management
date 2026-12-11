import { describe, expect, it } from "vitest";
import type { VndRoundingRule } from "@/lib/money/round";
import { proposedMoney, proposeRefund, type RefundBasisInput } from "./refund-model";

const NEAREST: VndRoundingRule = { unitVnd: 1, mode: "nearest" };
const base: RefundBasisInput = {
  billingUnit: "sessions",
  startDate: "2026-09-01",
  agreedPriceVnd: 2_000_000,
  sessionsPurchased: 20,
  periodDays: null,
  pauses: [],
  attended: 8,
  expiredCredits: 0,
  paidVnd: 2_000_000,
  releasedVnd: 0,
  sessionsReturnedBefore: 0,
  effectiveOn: "2026-11-01",
};

describe("proposedMoney", () => {
  it("pays back what was paid beyond the part still owed", () => {
    expect(proposedMoney(2_000_000, 2_000_000, 1_200_000)).toBe(1_200_000);
    expect(proposedMoney(1_000_000, 2_000_000, 1_200_000)).toBe(200_000);
  });
  it("is never negative nor more than was paid", () => {
    expect(proposedMoney(500_000, 2_000_000, 1_200_000)).toBe(0);
    expect(proposedMoney(3_000_000, 2_000_000, 2_000_000)).toBe(3_000_000);
    expect(proposedMoney(-100, 1000, 500)).toBe(0);
  });
});

describe("proposeRefund by sessions (defaults row 11: unused sessions x price per session)", () => {
  it("fully paid: refunds the unused sessions at the price per session", () => {
    const p = proposeRefund(base, NEAREST);
    expect(p).toMatchObject({ basis: "sessions", sessionsPurchased: 20, sessionsUsed: 8, sessionsLeft: 12, releasedVnd: 1_200_000, amountVnd: 1_200_000 });
  });

  it("partly paid: only the money beyond the used part comes back", () => {
    // Paid 1 000 000 of 2 000 000; 8 used sessions are worth 800 000, so 200 000 is above that.
    expect(proposeRefund({ ...base, paidVnd: 1_000_000 }, NEAREST)).toMatchObject({ releasedVnd: 1_200_000, amountVnd: 200_000 });
    // Paid less than the used part: nothing comes back, the unused part is still released.
    expect(proposeRefund({ ...base, paidVnd: 600_000 }, NEAREST)).toMatchObject({ releasedVnd: 1_200_000, amountVnd: 0 });
  });

  it("rounds per the center's rule (row 33)", () => {
    const odd = { ...base, agreedPriceVnd: 1_000_000, sessionsPurchased: 12, attended: 5, paidVnd: 1_000_000 };
    // 7 x 1 000 000 / 12 = 583 333.33
    expect(proposeRefund(odd, NEAREST).releasedVnd).toBe(583_333);
    expect(proposeRefund(odd, { unitVnd: 1000, mode: "nearest" }).releasedVnd).toBe(583_000);
    expect(proposeRefund(odd, { unitVnd: 1000, mode: "up" }).releasedVnd).toBe(584_000);
    expect(proposeRefund(odd, { unitVnd: 1000, mode: "down" }).releasedVnd).toBe(583_000);
  });

  it("counts expired make-up credits as used and caps used at the sessions bought", () => {
    expect(proposeRefund({ ...base, attended: 6, expiredCredits: 2 }, NEAREST).sessionsUsed).toBe(8);
    expect(proposeRefund({ ...base, attended: 25 }, NEAREST)).toMatchObject({ sessionsUsed: 20, sessionsLeft: 0, releasedVnd: 0, amountVnd: 0 });
  });

  it("does not offer sessions an earlier partial refund already returned", () => {
    const p = proposeRefund({ ...base, sessionsReturnedBefore: 5, releasedVnd: 500_000, paidVnd: 1_500_000 }, NEAREST);
    expect(p).toMatchObject({ sessionsLeft: 7, releasedVnd: 700_000, amountVnd: 700_000 });
  });

  it("never releases more than is still owed", () => {
    expect(proposeRefund({ ...base, releasedVnd: 1_900_000, sessionsReturnedBefore: 0 }, NEAREST).releasedVnd).toBe(100_000);
  });

  it("works with a huge price (bigint product)", () => {
    const p = proposeRefund({ ...base, agreedPriceVnd: 999_999_999_999, sessionsPurchased: 32_767, attended: 0, paidVnd: 999_999_999_999 }, NEAREST);
    expect(p.releasedVnd).toBe(999_999_999_999);
  });

  it("is manual without a price or without a course size", () => {
    expect(proposeRefund({ ...base, agreedPriceVnd: null }, NEAREST)).toMatchObject({ basis: "manual", releasedVnd: 0, amountVnd: 0 });
    expect(proposeRefund({ ...base, sessionsPurchased: null }, NEAREST).basis).toBe("manual");
  });
});

describe("proposeRefund by months (defaults row 130: unused days pro rata)", () => {
  const months: RefundBasisInput = { ...base, billingUnit: "months", sessionsPurchased: null, periodDays: 90, attended: 0, startDate: "2026-09-01", agreedPriceVnd: 9_000_000, paidVnd: 9_000_000 };

  it("spreads the price over the days and refunds the days not yet used", () => {
    // Effective 2026-10-01: days 1 Sep to 30 Sep used = 30 of 90.
    const p = proposeRefund({ ...months, effectiveOn: "2026-10-01" }, NEAREST);
    expect(p).toMatchObject({ basis: "months", daysTotal: 90, daysUsed: 30, daysLeft: 60, releasedVnd: 6_000_000, amountVnd: 6_000_000 });
  });

  it("paused days earn nothing", () => {
    const p = proposeRefund({ ...months, effectiveOn: "2026-10-01", pauses: [{ startsOn: "2026-09-11", endsOn: "2026-09-20" }] }, NEAREST);
    expect(p).toMatchObject({ daysUsed: 20, daysLeft: 70, releasedVnd: 7_000_000 });
  });

  it("refunds everything before the start and nothing after the period", () => {
    expect(proposeRefund({ ...months, effectiveOn: "2026-09-01" }, NEAREST)).toMatchObject({ daysUsed: 0, releasedVnd: 9_000_000, amountVnd: 9_000_000 });
    expect(proposeRefund({ ...months, effectiveOn: "2027-03-01" }, NEAREST)).toMatchObject({ daysUsed: 90, daysLeft: 0, releasedVnd: 0, amountVnd: 0 });
  });

  it("rounds per the rule and pays back only paid money", () => {
    const p = proposeRefund({ ...months, effectiveOn: "2026-10-01", agreedPriceVnd: 1_000_000, paidVnd: 500_000 }, { unitVnd: 1000, mode: "nearest" });
    // earned 30/90 x 1 000 000 = 333 333 -> 333 000; unused 667 000; paid 500 000 - earned 333 000 = 167 000
    expect(p).toMatchObject({ releasedVnd: 667_000, amountVnd: 167_000 });
  });

  it("is manual without a period", () => {
    expect(proposeRefund({ ...months, periodDays: null }, NEAREST).basis).toBe("manual");
  });
});
