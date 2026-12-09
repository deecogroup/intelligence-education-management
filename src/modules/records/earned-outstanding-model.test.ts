import { describe, expect, it } from "vitest";
import {
  groupEarnedOutstanding,
  overdueByAge,
  type OverdueFigure,
} from "./earned-outstanding-model";
import type { EarnedTuitionLine } from "./earned-tuition-model";

const line = (o: Partial<EarnedTuitionLine> & { n: number }): EarnedTuitionLine => ({
  enrolmentId: `e${o.n}`,
  branchId: "b1",
  studentId: `s${o.n}`,
  courseId: "c1",
  enrolmentStatus: "active",
  billingUnit: "sessions",
  startDate: "2026-01-01",
  endOn: null,
  endReason: null,
  noPrice: false,
  agreedPriceVnd: 1000,
  sessionsPurchased: 10,
  sessionsUsed: 0,
  earnedToDateVnd: 0,
  earnedInPeriodVnd: 0,
  paidVnd: 0,
  receivedNotEarnedVnd: 0,
  earnedNotPaidVnd: 0,
  ...o,
});

describe("groupEarnedOutstanding", () => {
  // Independent oracle: hand-written figures per group, not the model's own sums.
  const lines = [
    line({ n: 1, earnedInPeriodVnd: 300, earnedToDateVnd: 500, paidVnd: 800, receivedNotEarnedVnd: 300, earnedNotPaidVnd: 0 }),
    line({ n: 2, earnedInPeriodVnd: 100, earnedToDateVnd: 400, paidVnd: 150, receivedNotEarnedVnd: 0, earnedNotPaidVnd: 250 }),
    line({ n: 3, courseId: "c2", earnedInPeriodVnd: 50, earnedToDateVnd: 50, paidVnd: 50 }),
    line({ n: 4, branchId: "b2", earnedInPeriodVnd: 70, earnedToDateVnd: 70, paidVnd: 0, earnedNotPaidVnd: 70 }),
    line({ n: 5, noPrice: true, agreedPriceVnd: null, earnedToDateVnd: null, earnedInPeriodVnd: null, receivedNotEarnedVnd: null, earnedNotPaidVnd: null }),
  ];
  const { groups, total } = groupEarnedOutstanding(lines);

  it("groups per branch and course", () => {
    expect(groups.map((g) => `${g.branchId}/${g.courseId}`)).toEqual(["b1/c1", "b1/c2", "b2/c1"]);
  });
  it("adds earned, received-not-earned and outstanding per enrolment, no netting across students", () => {
    expect(groups[0]).toMatchObject({
      lineCount: 3,
      noPriceCount: 1,
      earnedInPeriodVnd: 400,
      earnedToDateVnd: 900,
      paidVnd: 950,
      receivedNotEarnedVnd: 300,
      outstandingVnd: 250,
    });
  });
  it("totals equal the sum of the groups", () => {
    const sum = (k: "earnedInPeriodVnd" | "earnedToDateVnd" | "paidVnd" | "receivedNotEarnedVnd" | "outstandingVnd") =>
      groups.reduce((a, g) => a + g[k], 0);
    expect(total.earnedInPeriodVnd).toBe(sum("earnedInPeriodVnd"));
    expect(total.receivedNotEarnedVnd).toBe(300);
    expect(total.outstandingVnd).toBe(320);
    expect(total.earnedToDateVnd).toBe(1020);
    expect(total.lineCount).toBe(5);
  });
  it("an empty report is all zero", () => {
    expect(groupEarnedOutstanding([])).toEqual({
      groups: [],
      total: expect.objectContaining({ lineCount: 0, earnedToDateVnd: 0, outstandingVnd: 0 }),
    });
  });
});

describe("overdueByAge", () => {
  const f = (enrolmentId: string, studentId: string, daysOverdue: number, overdueVnd: number): OverdueFigure => ({
    enrolmentId,
    studentId,
    branchId: "b1",
    overdueVnd,
    daysOverdue,
  });
  it("puts 0-7, 8-30 and 31+ days in the three buckets (edges 7/8 and 30/31)", () => {
    const r = overdueByAge([f("a", "s1", 0, 10), f("b", "s2", 7, 20), f("c", "s3", 8, 30), f("d", "s4", 30, 40), f("e", "s5", 31, 50), f("g", "s6", 400, 60)]);
    expect(r.buckets.map((b) => [b.bucket, b.amountVnd, b.enrolmentCount, b.studentCount])).toEqual([
      ["0-7", 30, 2, 2],
      ["8-30", 70, 2, 2],
      ["30+", 110, 2, 2],
    ]);
    expect(r.total).toEqual({ amountVnd: 210, enrolmentCount: 6, studentCount: 6 });
  });
  it("a student with two enrolments counts once per bucket and once in the total", () => {
    const r = overdueByAge([f("a", "s1", 3, 10), f("b", "s1", 5, 10), f("c", "s1", 40, 5)]);
    expect(r.buckets[0]).toMatchObject({ enrolmentCount: 2, studentCount: 1, amountVnd: 20 });
    expect(r.buckets[2]).toMatchObject({ enrolmentCount: 1, studentCount: 1 });
    expect(r.total.studentCount).toBe(1);
  });
  it("nothing overdue gives three empty buckets", () => {
    const r = overdueByAge([]);
    expect(r.buckets.every((b) => b.amountVnd === 0 && b.studentCount === 0)).toBe(true);
    expect(r.buckets).toHaveLength(3);
  });
});
