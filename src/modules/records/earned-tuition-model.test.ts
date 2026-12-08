import { describe, expect, it } from "vitest";
import type { VndRoundingRule } from "@/lib/money/round";
import {
  computeEarnedTuitionLine,
  earnedToDate,
  sumEarnedTuition,
  type EarnedTuitionAsOf,
  type EarnedTuitionInput,
} from "./earned-tuition-model";

const NEAREST: VndRoundingRule = { unitVnd: 1, mode: "nearest" };
const asOf = (date: string, o: Partial<EarnedTuitionAsOf> = {}): EarnedTuitionAsOf => ({
  asOf: date,
  attended: 0,
  expiredCredits: 0,
  paidVnd: 0,
  releasedVnd: 0,
  ...o,
});
const base = (o: Partial<EarnedTuitionInput> = {}): EarnedTuitionInput => ({
  enrolmentId: "e1",
  branchId: "b1",
  studentId: "s1",
  courseId: "c1",
  enrolmentStatus: "active",
  billingUnit: "sessions",
  startDate: "2026-01-01",
  agreedPriceVnd: 10_000_000,
  sessionsPurchased: 10,
  periodDays: null,
  pauses: [],
  endOn: null,
  endReason: null,
  open: asOf("2025-12-31"),
  close: asOf("2026-01-31"),
  ...o,
});
const months = (o: Partial<EarnedTuitionInput> = {}) =>
  base({ billingUnit: "months", sessionsPurchased: null, periodDays: 90, agreedPriceVnd: 9_000_000, ...o });
const sessionsEarned = (attended: number, o: Partial<EarnedTuitionInput> = {}, at: Partial<EarnedTuitionAsOf> = {}, rule = NEAREST) =>
  earnedToDate(base(o), asOf("2026-06-30", { attended, ...at }), rule);

describe("earned tuition, sessions", () => {
  it("is proportional: 3 of 10 sessions of 10 000 000", () => {
    expect(sessionsEarned(3)).toBe(3_000_000);
    expect(sessionsEarned(0)).toBe(0);
  });
  it("mid-course join: 6 purchased of a 24-session course divides by 6", () => {
    expect(sessionsEarned(2, { sessionsPurchased: 6, agreedPriceVnd: 6_000_000 })).toBe(2_000_000);
  });
  it("rounds with the rule: 3 sessions, price 10 000 000 / 3 per session", () => {
    const o = { sessionsPurchased: 3 };
    expect(sessionsEarned(1, o)).toBe(3_333_333);
    expect(sessionsEarned(1, o, {}, { unitVnd: 1000, mode: "nearest" })).toBe(3_333_000);
    expect(sessionsEarned(1, o, {}, { unitVnd: 1000, mode: "up" })).toBe(3_334_000);
    expect(sessionsEarned(1, o, {}, { unitVnd: 1000, mode: "down" })).toBe(3_333_000);
    expect(sessionsEarned(2, o, {}, { unitVnd: 1, mode: "up" })).toBe(6_666_667);
    expect(sessionsEarned(2, o, {}, { unitVnd: 1, mode: "down" })).toBe(6_666_666);
  });
  it("caps used at purchased and earns exactly the price on the last session (odd price, unit 1000)", () => {
    const o = { sessionsPurchased: 3, agreedPriceVnd: 1_000_001 };
    const rule: VndRoundingRule = { unitVnd: 1000, mode: "up" };
    expect(sessionsEarned(3, o, {}, rule)).toBe(1_000_001);
    expect(sessionsEarned(5, o, {}, rule)).toBe(1_000_001);
  });
  it("counts expired make-up credits as used, also when reaching the cap", () => {
    expect(sessionsEarned(2, {}, { expiredCredits: 1 })).toBe(3_000_000);
    expect(sessionsEarned(8, {}, { expiredCredits: 5 })).toBe(10_000_000);
  });
  it("is 0 before the start date and null without a price", () => {
    expect(earnedToDate(base(), asOf("2025-12-31", { attended: 3 }), NEAREST)).toBe(0);
    expect(earnedToDate(base({ agreedPriceVnd: null }), asOf("2026-06-30", { attended: 3 }), NEAREST)).toBeNull();
  });
  it("is capped at price minus released after a refund that does not end the enrolment", () => {
    expect(sessionsEarned(8, {}, { releasedVnd: 4_000_000 })).toBe(6_000_000);
    expect(sessionsEarned(2, {}, { releasedVnd: 4_000_000 })).toBe(2_000_000);
    expect(sessionsEarned(10, {}, { releasedVnd: 12_000_000 })).toBe(0);
  });
});

describe("earned tuition, months", () => {
  const e = (date: string, o: Partial<EarnedTuitionInput> = {}, at: Partial<EarnedTuitionAsOf> = {}) =>
    earnedToDate(months(o), asOf(date, at), NEAREST);
  it("accrues per day, both ends included: 30 of 90 days = a third", () => {
    expect(e("2026-01-30")).toBe(3_000_000);
    expect(e("2026-01-01")).toBe(100_000);
  });
  it("a start mid-month earns a partial first month", () => {
    const o = { startDate: "2026-01-16" };
    expect(e("2026-01-31", o)).toBe(1_600_000); // 16 days
    expect(e("2026-01-15", o)).toBe(0);
  });
  it("a pause inside one month earns nothing for its days", () => {
    const o = { pauses: [{ startsOn: "2026-01-11", endsOn: "2026-01-20" }] };
    expect(e("2026-01-31", o)).toBe(2_100_000); // 31 - 10 days
    expect(e("2026-01-15", o)).toBe(1_000_000); // days 1..10
  });
  it("a pause across a month end counts in both months", () => {
    const o = { pauses: [{ startsOn: "2026-01-25", endsOn: "2026-02-05" }] };
    expect(e("2026-01-31", o)).toBe(2_400_000); // 31 - 7 = 24 days
    expect(e("2026-02-28", o)).toBe(4_700_000); // 59 - 12 = 47 days
  });
  it("accrual runs past the planned end when paused and stops at the price", () => {
    const o = { pauses: [{ startsOn: "2026-01-11", endsOn: "2026-01-20" }] };
    // planned end of 90 days is 2026-03-31; with 10 paused days it is 2026-04-10
    expect(e("2026-03-31", o)).toBe(8_000_000); // 80 accrued days on the nominal end
    expect(e("2026-04-10", o)).toBe(9_000_000);
    expect(e("2026-12-31", o)).toBe(9_000_000);
  });
  it("overlapping pauses are not subtracted twice", () => {
    const o = { pauses: [{ startsOn: "2026-01-11", endsOn: "2026-01-20" }, { startsOn: "2026-01-15", endsOn: "2026-01-25" }] };
    expect(e("2026-01-31", o)).toBe(1_600_000); // 31 - 15 (merged) = 16 days
  });
  it("a pause before the start or after the as-of date changes nothing", () => {
    const o = { pauses: [{ startsOn: "2025-12-01", endsOn: "2025-12-10" }, { startsOn: "2026-03-01", endsOn: "2026-03-05" }] };
    expect(e("2026-01-10", o)).toBe(1_000_000);
  });
  it("a start after the as-of date earns 0", () => {
    expect(e("2026-01-31", { startDate: "2026-02-01" })).toBe(0);
  });
  it("planned end of Jan 31 + 1 month uses the given period days", () => {
    // Postgres: 2026-01-31 + 1 month = 2026-02-28 -> 28 days
    const o = { startDate: "2026-01-31", periodDays: 28, agreedPriceVnd: 2_800_000 };
    expect(e("2026-02-27", o)).toBe(2_800_000);
    expect(e("2026-02-03", o)).toBe(400_000);
  });
  it("a refund that ends the enrolment stops accrual at endOn - 1 and caps at price - released", () => {
    const o = { endOn: "2026-01-21", endReason: "refund" as const };
    expect(e("2026-03-31", o)).toBe(2_000_000); // 20 days
    expect(e("2026-03-31", { ...o }, { releasedVnd: 8_000_000 })).toBe(1_000_000);
  });
  it("a transfer stops the old enrolment on the transfer date", () => {
    const o = { endOn: "2026-01-11", endReason: "transfer" as const };
    expect(e("2026-06-30", o)).toBe(1_000_000);
  });
  it("without period days nothing is earned", () => {
    expect(e("2026-01-31", { periodDays: null })).toBe(0);
  });
});

describe("earned tuition line", () => {
  it("refund after the money went back: received-not-earned from the remaining paid", () => {
    const l = computeEarnedTuitionLine(
      base({
        endOn: "2026-01-20",
        endReason: "refund",
        open: asOf("2025-12-31", { paidVnd: 10_000_000 }),
        close: asOf("2026-01-31", { attended: 3, paidVnd: 5_000_000, releasedVnd: 7_000_000 }),
      }),
      NEAREST,
    );
    expect(l.earnedToDateVnd).toBe(3_000_000);
    expect(l.receivedNotEarnedVnd).toBe(2_000_000);
    expect(l.earnedNotPaidVnd).toBe(0);
  });
  it("a release in the period can make earned in the period negative (a reversal)", () => {
    const l = computeEarnedTuitionLine(
      base({
        startDate: "2025-06-01",
        open: asOf("2025-12-31", { attended: 8 }),
        close: asOf("2026-01-31", { attended: 8, releasedVnd: 5_000_000 }),
      }),
      NEAREST,
    );
    expect(l.earnedInPeriodVnd).toBe(5_000_000 - 8_000_000);
  });
  it("transfer: the new enrolment with carried money and no sessions yet", () => {
    const l = computeEarnedTuitionLine(
      base({ open: asOf("2025-12-31"), close: asOf("2026-01-31", { paidVnd: 4_000_000 }) }),
      NEAREST,
    );
    expect(l.earnedToDateVnd).toBe(0);
    expect(l.receivedNotEarnedVnd).toBe(4_000_000);
  });
  it("paid below earned: received-not-earned 0, earned-not-paid positive", () => {
    const l = computeEarnedTuitionLine(base({ close: asOf("2026-01-31", { attended: 5, paidVnd: 2_000_000 }) }), NEAREST);
    expect(l.receivedNotEarnedVnd).toBe(0);
    expect(l.earnedNotPaidVnd).toBe(3_000_000);
    expect(l.sessionsUsed).toBe(5);
  });
  it("no price: null figures, paid kept, counted and not summed", () => {
    const l = computeEarnedTuitionLine(base({ agreedPriceVnd: null, close: asOf("2026-01-31", { paidVnd: 1_000_000 }) }), NEAREST);
    expect(l).toMatchObject({ noPrice: true, earnedToDateVnd: null, earnedInPeriodVnd: null, receivedNotEarnedVnd: null, paidVnd: 1_000_000 });
    const priced = computeEarnedTuitionLine(base({ close: asOf("2026-01-31", { attended: 1, paidVnd: 5_000_000 }) }), NEAREST);
    const t = sumEarnedTuition([l, priced]);
    expect(t).toEqual({
      lineCount: 2,
      noPriceCount: 1,
      earnedInPeriodVnd: 1_000_000,
      earnedToDateVnd: 1_000_000,
      paidVnd: 5_000_000,
      receivedNotEarnedVnd: 4_000_000,
      earnedNotPaidVnd: 0,
    });
  });
  it("totals equal the sum of the rounded lines", () => {
    const lines = [1, 2, 3].map((n) =>
      computeEarnedTuitionLine(
        base({ enrolmentId: `e${n}`, sessionsPurchased: 3, agreedPriceVnd: 1_000_000, close: asOf("2026-01-31", { attended: n % 3, paidVnd: 100 }) }),
        { unitVnd: 1000, mode: "nearest" },
      ),
    );
    const t = sumEarnedTuition(lines);
    expect(t.earnedToDateVnd).toBe(lines.reduce((s, l) => s + l.earnedToDateVnd!, 0));
    expect(t.earnedInPeriodVnd).toBe(lines.reduce((s, l) => s + l.earnedInPeriodVnd!, 0));
  });
});

describe("months add up to the year", () => {
  // Deterministic pseudo-random inputs; each month's earned is close - open of cumulative figures.
  let seed = 12345;
  const rnd = (n: number) => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed % n;
  };
  const monthEnd = (m: number) => new Date(Date.UTC(2026, m + 1, 0)).toISOString().slice(0, 10);
  it("twelve consecutive months equal the cumulative figure, with sessions and months courses", () => {
    for (let i = 0; i < 200; i++) {
      const sessions = rnd(2) === 0;
      const price = 1_000_000 + rnd(9_000_000) * 7 + rnd(1000);
      const rule: VndRoundingRule = { unitVnd: ([1, 100, 500, 1000] as const)[rnd(4)], mode: (["nearest", "up", "down"] as const)[rnd(3)] };
      const purchased = 1 + rnd(40);
      const periodDays = 28 + rnd(300);
      const pauseStart = rnd(200);
      const start = new Date(Date.UTC(2026, 0, 1 + rnd(120)));
      const input = (open: string, close: string, k: number): EarnedTuitionInput =>
        base({
          billingUnit: sessions ? "sessions" : "months",
          sessionsPurchased: sessions ? purchased : null,
          periodDays: sessions ? null : periodDays,
          agreedPriceVnd: price,
          startDate: start.toISOString().slice(0, 10),
          pauses: [{ startsOn: new Date(Date.UTC(2026, 0, 1 + pauseStart)).toISOString().slice(0, 10), endsOn: new Date(Date.UTC(2026, 0, 10 + pauseStart + rnd(30))).toISOString().slice(0, 10) }],
          open: asOf(open, { attended: Math.min(k * 3, 60) , releasedVnd: 0 }),
          close: asOf(close, { attended: Math.min((k + 1) * 3, 60) }),
        });
      let sum = 0;
      let prevEnd = "2025-12-31";
      for (let m = 0; m < 12; m++) {
        const end = monthEnd(m);
        sum += computeEarnedTuitionLine(input(prevEnd, end, m), rule).earnedInPeriodVnd!;
        prevEnd = end;
      }
      const cumulative = earnedToDate(input("2025-12-31", "2026-12-31", 11), input("2025-12-31", "2026-12-31", 11).close, rule)!;
      expect(sum).toBe(cumulative);
      expect(cumulative).toBeLessThanOrEqual(price);
    }
  });
});
