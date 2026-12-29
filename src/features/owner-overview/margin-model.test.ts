import { describe, expect, it } from "vitest";
import type {
  CommissionCell,
  PayCell,
} from "@/features/finance-reports/pay-commission-model";
import type { EarnedTuitionReport } from "@/modules/records";
import { buildMarginOverview, type MarginFlows } from "./margin-model";
import { moneyMonths } from "./money-params";

const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const C1 = "c1000000-0000-4000-8000-000000000001";
const C2 = "c2000000-0000-4000-8000-000000000002";
const MONTHS = moneyMonths("2026-12");
const branches = [
  { id: A, name: "Chi nhánh A" },
  { id: B, name: "Chi nhánh B" },
];

const tot = (earned: number, noPrice = 0) => ({
  lineCount: 0,
  noPriceCount: noPrice,
  earnedInPeriodVnd: earned,
  earnedToDateVnd: 0,
  paidVnd: 0,
  receivedNotEarnedVnd: 0,
  earnedNotPaidVnd: 0,
});
const line = (branchId: string, courseId: string, earned: number) =>
  ({ branchId, courseId, earnedInPeriodVnd: earned }) as never;
function earnedMonth(
  month: string,
  parts: { branchId: string; courseId: string; earned: number }[],
  noPrice = 0,
): EarnedTuitionReport {
  const byBranch: Record<string, ReturnType<typeof tot>> = {};
  for (const p of parts)
    byBranch[p.branchId] = tot(
      (byBranch[p.branchId]?.earnedInPeriodVnd ?? 0) + p.earned,
    );
  return {
    month,
    from: "",
    to: "",
    rounding: "none" as never,
    lines: parts.map((p) => line(p.branchId, p.courseId, p.earned)),
    totals: tot(
      parts.reduce((n, p) => n + p.earned, 0),
      noPrice,
    ),
    byBranch,
  };
}
const payCell = (o: Partial<PayCell> = {}): PayCell => ({
  approvedVnd: 0,
  approvedStatementCount: 0,
  approvedTeacherCount: 0,
  draftVnd: 0,
  draftStatementCount: 0,
  draftTeacherCount: 0,
  unpricedLineCount: 0,
  provisional: false,
  ...o,
});
const comCell = (o: Partial<CommissionCell> = {}): CommissionCell => ({
  approvedVnd: 0,
  approvedStatementCount: 0,
  approvedSalesCount: 0,
  draftVnd: 0,
  draftStatementCount: 0,
  unfiledVnd: 0,
  unfiledLineCount: 0,
  provisionalVnd: 0,
  provisional: false,
  ...o,
});

type Cells = {
  pay?: Record<string, Partial<PayCell>>;
  com?: Record<string, Partial<CommissionCell>>;
};
function flows(
  earned: EarnedTuitionReport[],
  cells: Cells = {},
  extra: Partial<MarginFlows> = {},
): MarginFlows {
  const payRows = MONTHS.flatMap((m) =>
    branches.map((b) => ({
      branchId: b.id,
      month: m,
      ...payCell(cells.pay?.[`${b.id}|${m}`]),
    })),
  );
  const comRows = MONTHS.flatMap((m) =>
    branches.map((b) => ({
      branchId: b.id,
      month: m,
      ...comCell(cells.com?.[`${b.id}|${m}`]),
    })),
  );
  return {
    earned,
    payCommission: {
      pay: { rows: payRows, byMonth: {}, total: payCell() },
      commission: { rows: comRows, byMonth: {}, total: comCell() },
    },
    messages: [],
    discounts: { from: MONTHS[0], to: "2026-12", cells: [] },
    rewards: { from: MONTHS[0], to: "2026-12", cells: [] },
    courseCosts: [],
    ...extra,
  };
}
const empty = () => MONTHS.map((m) => earnedMonth(m, []));
const names = new Map([
  [C1, "Khóa 1"],
  [C2, "Khóa 2"],
]);
const build = (f: MarginFlows, month = "2026-11", currentMonth = "2026-12") =>
  buildMarginOverview({
    month,
    currentMonth,
    branches,
    flows: f,
    courseNames: names,
  });
const NOV = "2026-11";
const at = (o: ReturnType<typeof build>, month: string) =>
  o.months.find((m) => m.month === month)!;

describe("buildMarginOverview", () => {
  const earned = MONTHS.map((m) =>
    earnedMonth(m, [
      { branchId: A, courseId: C1, earned: 1000 },
      { branchId: A, courseId: C2, earned: 500 },
      { branchId: B, courseId: C1, earned: 300 },
    ]),
  );
  const cells: Cells = {
    pay: {
      [`${A}|${NOV}`]: { approvedVnd: 400, approvedStatementCount: 1 },
      [`${B}|${NOV}`]: { approvedVnd: 100, approvedStatementCount: 1 },
    },
    com: { [`${A}|${NOV}`]: { approvedVnd: 50, approvedStatementCount: 1 } },
  };
  const extra: Partial<MarginFlows> = {
    messages: [
      {
        branchId: A,
        courseId: C1,
        month: NOV,
        costVnd: 20,
        messageCount: 4,
        zeroCostCount: 1,
      },
      {
        branchId: A,
        courseId: null,
        month: NOV,
        costVnd: 10,
        messageCount: 2,
        zeroCostCount: 0,
      },
    ],
    discounts: {
      from: MONTHS[0],
      to: "2026-12",
      cells: [{ month: NOV, branchId: A, lineCount: 1, discountVnd: 70 }],
    },
    rewards: {
      from: MONTHS[0],
      to: "2026-12",
      cells: [
        {
          month: NOV,
          branchId: B,
          rewardCount: 2,
          rewardVnd: 90,
          unvaluedCount: 1,
        },
      ],
    },
    courseCosts: [
      {
        branchId: A,
        courseId: C1,
        month: NOV,
        payApprovedVnd: 300,
        payDraftVnd: 0,
        commissionApprovedVnd: 50,
        commissionDraftVnd: 0,
        commissionUnfiledVnd: 0,
      },
      {
        branchId: A,
        courseId: C2,
        month: NOV,
        payApprovedVnd: 100,
        payDraftVnd: 0,
        commissionApprovedVnd: 0,
        commissionDraftVnd: 0,
        commissionUnfiledVnd: 0,
      },
      {
        branchId: B,
        courseId: C1,
        month: NOV,
        payApprovedVnd: 60,
        payDraftVnd: 0,
        commissionApprovedVnd: 0,
        commissionDraftVnd: 0,
        commissionUnfiledVnd: 0,
      },
      {
        branchId: B,
        courseId: null,
        month: NOV,
        payApprovedVnd: 40,
        payDraftVnd: 0,
        commissionApprovedVnd: 0,
        commissionDraftVnd: 0,
        commissionUnfiledVnd: 0,
      },
    ],
  };
  const o = build(flows(earned, cells, extra));

  it("has 13 months, margin = earned - pay - commission - messages, discounts and rewards shown only", () => {
    expect(o.months).toHaveLength(13);
    const a = at(o, NOV).byBranch[A];
    expect(a).toMatchObject({
      earnedVnd: 1500,
      payVnd: 400,
      commissionVnd: 50,
      messageVnd: 30,
      marginVnd: 1020,
      discountVnd: 70,
      zeroCostMessageCount: 1,
    });
    const b = at(o, NOV).byBranch[B];
    expect(b).toMatchObject({
      earnedVnd: 300,
      payVnd: 100,
      marginVnd: 200,
      referralRewardVnd: 90,
      unvaluedRewardCount: 1,
    });
    expect(at(o, NOV).total).toMatchObject({
      earnedVnd: 1800,
      payVnd: 500,
      commissionVnd: 50,
      messageVnd: 30,
      marginVnd: 1220,
      discountVnd: 70,
      referralRewardVnd: 90,
    });
  });

  it("is not provisional when approved, closed and every statement exists", () => {
    expect(at(o, NOV).total.provisional).toBe(false);
    expect(at(o, NOV).total.reasons).toEqual([]);
  });

  it("courses and the null line add up to the chosen month's total", () => {
    const sum = (
      k: "earnedVnd" | "payVnd" | "commissionVnd" | "messageVnd" | "marginVnd",
    ) => o.courses.reduce((n, c) => n + c[k], 0);
    const t = at(o, NOV).total;
    expect(sum("earnedVnd")).toBe(t.earnedVnd);
    expect(sum("payVnd")).toBe(t.payVnd);
    expect(sum("commissionVnd")).toBe(t.commissionVnd);
    expect(sum("messageVnd")).toBe(t.messageVnd);
    expect(sum("marginVnd")).toBe(t.marginVnd);
  });

  it("sorts courses by margin, the null line last, with names", () => {
    expect(o.courses.map((c) => c.courseId)).toEqual([C1, C2, null]);
    expect(o.courses[0]).toMatchObject({
      courseName: "Khóa 1",
      earnedVnd: 1300,
      payVnd: 360,
      marginVnd: 870,
    });
    expect(o.courses[2]).toMatchObject({
      courseName: null,
      earnedVnd: 0,
      payVnd: 40,
      messageVnd: 10,
      marginVnd: -50,
    });
  });

  it("one branch only", () => {
    const one = buildMarginOverview({
      month: NOV,
      currentMonth: "2026-12",
      branches: [branches[0]],
      flows: flows(earned, cells, extra),
      courseNames: names,
    });
    expect(at(one, NOV).total.earnedVnd).toBe(1800);
    expect(Object.keys(at(one, NOV).byBranch)).toEqual([A]);
    expect(at(one, NOV).total.payVnd).toBe(400);
  });
});

describe("provisional reasons", () => {
  const e = MONTHS.map((m) =>
    earnedMonth(m, [{ branchId: A, courseId: C1, earned: 100 }]),
  );
  const reasonsOf = (
    cells: Cells,
    month = NOV,
    current = "2026-12",
    branch = A,
  ) =>
    at(build(flows(e, cells), month, current), month).byBranch[branch].reasons;
  const paid = { approvedStatementCount: 1, approvedVnd: 10 };

  it("month_open on the current month", () => {
    expect(reasonsOf({ pay: { [`${A}|2026-12`]: paid } }, "2026-12")).toEqual([
      "month_open",
    ]);
  });
  it("pay_draft on a draft statement or an unpriced line", () => {
    expect(
      reasonsOf({
        pay: {
          [`${A}|${NOV}`]: { ...paid, draftStatementCount: 1, draftVnd: 5 },
        },
      }),
    ).toEqual(["pay_draft"]);
    expect(
      reasonsOf({
        pay: { [`${A}|${NOV}`]: { ...paid, unpricedLineCount: 2 } },
      }),
    ).toEqual(["pay_draft"]);
  });
  it("pay_missing when revenue was earned and there is no statement; not when nothing was earned", () => {
    expect(reasonsOf({})).toEqual(["pay_missing"]);
    expect(
      reasonsOf({ pay: { [`${A}|${NOV}`]: { draftStatementCount: 1 } } }),
    ).toEqual(["pay_draft"]);
    expect(reasonsOf({}, NOV, "2026-12", B)).toEqual([]);
  });
  it("commission_draft and commission_unfiled come from the counts, not the amounts", () => {
    const pay = { [`${A}|${NOV}`]: paid };
    expect(
      reasonsOf({
        pay,
        com: { [`${A}|${NOV}`]: { draftStatementCount: 1, draftVnd: 0 } },
      }),
    ).toEqual(["commission_draft"]);
    expect(
      reasonsOf({
        pay,
        com: { [`${A}|${NOV}`]: { unfiledLineCount: 1, unfiledVnd: 0 } },
      }),
    ).toEqual(["commission_unfiled"]);
    expect(
      reasonsOf({
        pay,
        com: {
          [`${A}|${NOV}`]: { approvedVnd: 99, approvedStatementCount: 1 },
        },
      }),
    ).toEqual([]);
  });
  it("deducts approved only and prints the pending amounts", () => {
    const m = at(
      build(
        flows(e, {
          pay: {
            [`${A}|${NOV}`]: { ...paid, draftStatementCount: 1, draftVnd: 7 },
          },
          com: {
            [`${A}|${NOV}`]: {
              approvedVnd: 3,
              approvedStatementCount: 1,
              draftVnd: 4,
              draftStatementCount: 1,
              unfiledVnd: 5,
              unfiledLineCount: 1,
            },
          },
        }),
      ),
      NOV,
    ).total;
    expect(m).toMatchObject({
      payVnd: 10,
      commissionVnd: 3,
      marginVnd: 87,
      pendingPayVnd: 7,
      pendingCommissionVnd: 9,
      provisional: true,
    });
    expect(m.reasons).toEqual([
      "pay_draft",
      "commission_draft",
      "commission_unfiled",
    ]);
  });
  it("a combined month has the union of the branches' reasons; a course takes its branches' state", () => {
    const e2 = MONTHS.map((m) =>
      earnedMonth(m, [
        { branchId: A, courseId: C1, earned: 100 },
        { branchId: B, courseId: C2, earned: 100 },
      ]),
    );
    const o = build(
      flows(e2, {
        pay: {
          [`${A}|${NOV}`]: paid,
          [`${B}|${NOV}`]: { ...paid, draftStatementCount: 1 },
        },
      }),
    );
    expect(at(o, NOV).total.reasons).toEqual(["pay_draft"]);
    expect(at(o, NOV).byBranch[A].provisional).toBe(false);
    expect(
      Object.fromEntries(o.courses.map((c) => [c.courseId, c.provisional])),
    ).toEqual({ [C1]: false, [C2]: true });
  });
});

describe("negative margin and the null course", () => {
  it("keeps a negative margin signed and lists a costs-only null line", () => {
    const e = MONTHS.map((m) =>
      earnedMonth(m, [{ branchId: A, courseId: C1, earned: 100 }]),
    );
    const o = build(
      flows(
        e,
        {
          pay: {
            [`${A}|${NOV}`]: { approvedVnd: 300, approvedStatementCount: 1 },
          },
        },
        {
          courseCosts: [
            {
              branchId: A,
              courseId: C1,
              month: NOV,
              payApprovedVnd: 250,
              payDraftVnd: 0,
              commissionApprovedVnd: 0,
              commissionDraftVnd: 0,
              commissionUnfiledVnd: 0,
            },
            {
              branchId: A,
              courseId: null,
              month: NOV,
              payApprovedVnd: 50,
              payDraftVnd: 0,
              commissionApprovedVnd: 0,
              commissionDraftVnd: 0,
              commissionUnfiledVnd: 0,
            },
          ],
        },
      ),
    );
    expect(at(o, NOV).total.marginVnd).toBe(-200);
    expect(o.courses.map((c) => [c.courseId, c.marginVnd])).toEqual([
      [C1, -150],
      [null, -50],
    ]);
  });

  it("is empty without branches", () => {
    const o = buildMarginOverview({
      month: NOV,
      currentMonth: "2026-12",
      branches: [],
      flows: flows(empty()),
      courseNames: names,
    });
    expect(at(o, NOV).total.marginVnd).toBe(0);
    expect(o.courses).toEqual([]);
  });

  it("repeats the number of enrolments without a price", () => {
    const e = MONTHS.map((m) => earnedMonth(m, [], m === NOV ? 3 : 0));
    expect(build(flows(e)).noPriceCount).toBe(3);
  });
});
