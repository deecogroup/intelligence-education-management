// Known costs and teaching margin (issue #159, ADR 0024): the overview model. Pure: turns the figures slices A
// and C already compute (earned tuition, approved pay and commission, message costs, discounts, referral
// rewards) into one value per figure, month and branch, and the chosen month per course. It never recomputes a
// money rule. Margin = earned - approved pay - approved commission - message costs. Discounts and referral
// rewards are shown, never deducted. Drafts and unfiled commission are reported apart ("not yet deducted").
import type {
  CommissionCell,
  PayCell,
} from "@/features/finance-reports/pay-commission-model";
import type { PayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import type { ReferralRewardMonths } from "@/features/referrals/reward-months";
import type { DiscountMonths, EarnedTuitionReport } from "@/modules/records";

export type ProvisionalReason =
  | "month_open"
  | "pay_draft"
  | "pay_missing"
  | "commission_draft"
  | "commission_unfiled";

export type MarginFigures = {
  earnedVnd: number;
  payVnd: number;
  commissionVnd: number;
  messageVnd: number;
  discountVnd: number;
  referralRewardVnd: number;
  /** earned - pay - commission - message; may be negative. */
  marginVnd: number;
  /** Draft pay statements. */
  pendingPayVnd: number;
  /** Draft commission statements and lines on no statement. */
  pendingCommissionVnd: number;
  provisional: boolean;
  reasons: ProvisionalReason[];
  zeroCostMessageCount: number;
  unvaluedRewardCount: number;
};

export type MarginMonth = {
  month: string;
  total: MarginFigures;
  byBranch: Record<string, MarginFigures>;
};

export type CourseMargin = {
  /** null = costs that belong to no course ("not split by course"). */
  courseId: string | null;
  courseName: string | null;
  earnedVnd: number;
  payVnd: number;
  commissionVnd: number;
  messageVnd: number;
  marginVnd: number;
  pendingVnd: number;
  provisional: boolean;
};

export type OwnerMarginOverview = {
  month: string;
  currentMonth: string;
  branches: { id: string; name: string }[];
  /** 13 months, oldest first, as MoneyMonth. */
  months: MarginMonth[];
  /** The chosen month, the chosen branches together; largest margin first, the null line last. */
  courses: CourseMargin[];
  noPriceCount: number;
};

export type MessageCostRow = {
  branchId: string;
  courseId: string | null;
  month: string;
  costVnd: number;
  messageCount: number;
  zeroCostCount: number;
};
export type CourseCostRow = {
  branchId: string;
  courseId: string | null;
  month: string;
  payApprovedVnd: number;
  payDraftVnd: number;
  commissionApprovedVnd: number;
  commissionDraftVnd: number;
  commissionUnfiledVnd: number;
};

export type MarginFlows = {
  earned: EarnedTuitionReport[];
  payCommission: Pick<PayCommissionReport, "pay" | "commission">;
  messages: MessageCostRow[];
  discounts: DiscountMonths;
  rewards: ReferralRewardMonths;
  /** The chosen month only, per branch and course (null = no course). */
  courseCosts: CourseCostRow[];
};

export const REASON_ORDER: readonly ProvisionalReason[] = [
  "month_open",
  "pay_draft",
  "pay_missing",
  "commission_draft",
  "commission_unfiled",
];

export const zeroMargin = (): MarginFigures => ({
  earnedVnd: 0,
  payVnd: 0,
  commissionVnd: 0,
  messageVnd: 0,
  discountVnd: 0,
  referralRewardVnd: 0,
  marginVnd: 0,
  pendingPayVnd: 0,
  pendingCommissionVnd: 0,
  provisional: false,
  reasons: [],
  zeroCostMessageCount: 0,
  unvaluedRewardCount: 0,
});

const cellKey = (branchId: string, month: string) => `${branchId}|${month}`;

export function buildMarginOverview(input: {
  month: string;
  currentMonth: string;
  branches: { id: string; name: string }[];
  flows: MarginFlows;
  courseNames: ReadonlyMap<string, string> | Record<string, string>;
}): OwnerMarginOverview {
  const { branches, flows } = input;
  const names =
    input.courseNames instanceof Map
      ? input.courseNames
      : new Map(Object.entries(input.courseNames));

  const payAt = new Map<string, PayCell>();
  for (const r of flows.payCommission.pay.rows)
    payAt.set(cellKey(r.branchId, r.month), r);
  const comAt = new Map<string, CommissionCell>();
  for (const r of flows.payCommission.commission?.rows ?? [])
    comAt.set(cellKey(r.branchId, r.month), r);
  const messageAt = new Map<string, { vnd: number; zero: number }>();
  for (const m of flows.messages) {
    const cur = messageAt.get(cellKey(m.branchId, m.month)) ?? {
      vnd: 0,
      zero: 0,
    };
    cur.vnd += m.costVnd;
    cur.zero += m.zeroCostCount;
    messageAt.set(cellKey(m.branchId, m.month), cur);
  }
  const discountAt = new Map<string, number>();
  for (const c of flows.discounts.cells)
    discountAt.set(cellKey(c.branchId, c.month), c.discountVnd);
  const rewardAt = new Map<string, { vnd: number; unvalued: number }>();
  for (const c of flows.rewards.cells)
    rewardAt.set(cellKey(c.branchId, c.month), {
      vnd: c.rewardVnd,
      unvalued: c.unvaluedCount,
    });

  const branchFigures = (
    month: string,
    branchId: string,
    earnedVnd: number,
  ): MarginFigures => {
    const pay = payAt.get(cellKey(branchId, month));
    const com = comAt.get(cellKey(branchId, month));
    const msg = messageAt.get(cellKey(branchId, month));
    const reward = rewardAt.get(cellKey(branchId, month));
    const reasons = new Set<ProvisionalReason>();
    if (month === input.currentMonth) reasons.add("month_open");
    if (pay && (pay.draftStatementCount > 0 || pay.unpricedLineCount > 0))
      reasons.add("pay_draft");
    if (
      earnedVnd !== 0 &&
      (pay?.approvedStatementCount ?? 0) + (pay?.draftStatementCount ?? 0) === 0
    )
      reasons.add("pay_missing");
    if (com && com.draftStatementCount > 0) reasons.add("commission_draft");
    if (com && com.unfiledLineCount > 0) reasons.add("commission_unfiled");
    const f = zeroMargin();
    f.earnedVnd = earnedVnd;
    f.payVnd = pay?.approvedVnd ?? 0;
    f.commissionVnd = com?.approvedVnd ?? 0;
    f.messageVnd = msg?.vnd ?? 0;
    f.discountVnd = discountAt.get(cellKey(branchId, month)) ?? 0;
    f.referralRewardVnd = reward?.vnd ?? 0;
    f.pendingPayVnd = pay?.draftVnd ?? 0;
    f.pendingCommissionVnd = (com?.draftVnd ?? 0) + (com?.unfiledVnd ?? 0);
    f.zeroCostMessageCount = msg?.zero ?? 0;
    f.unvaluedRewardCount = reward?.unvalued ?? 0;
    f.reasons = REASON_ORDER.filter((r) => reasons.has(r));
    f.provisional = f.reasons.length > 0;
    f.marginVnd = f.earnedVnd - f.payVnd - f.commissionVnd - f.messageVnd;
    return f;
  };

  const sum = (
    parts: MarginFigures[],
    earnedVnd: number,
    month: string,
  ): MarginFigures => {
    const f = zeroMargin();
    const reasons = new Set<ProvisionalReason>();
    for (const p of parts) {
      f.payVnd += p.payVnd;
      f.commissionVnd += p.commissionVnd;
      f.messageVnd += p.messageVnd;
      f.discountVnd += p.discountVnd;
      f.referralRewardVnd += p.referralRewardVnd;
      f.pendingPayVnd += p.pendingPayVnd;
      f.pendingCommissionVnd += p.pendingCommissionVnd;
      f.zeroCostMessageCount += p.zeroCostMessageCount;
      f.unvaluedRewardCount += p.unvaluedRewardCount;
      for (const r of p.reasons) reasons.add(r);
    }
    void month;
    f.earnedVnd = earnedVnd;
    f.reasons = REASON_ORDER.filter((r) => reasons.has(r));
    f.provisional = f.reasons.length > 0;
    f.marginVnd = f.earnedVnd - f.payVnd - f.commissionVnd - f.messageVnd;
    return f;
  };

  const months: MarginMonth[] = flows.earned.map((e) => {
    const byBranch: Record<string, MarginFigures> = {};
    for (const b of branches)
      byBranch[b.id] = branchFigures(
        e.month,
        b.id,
        e.byBranch[b.id]?.earnedInPeriodVnd ?? 0,
      );
    const earnedTotal = branches.length ? e.totals.earnedInPeriodVnd : 0;
    return {
      month: e.month,
      total: sum(Object.values(byBranch), earnedTotal, e.month),
      byBranch,
    };
  });

  // ----- the chosen month per course -----
  const chosen = flows.earned.find((e) => e.month === input.month);
  const chosenMonth = months.find((m) => m.month === input.month);
  type Acc = {
    earned: number;
    pay: number;
    commission: number;
    message: number;
    pending: number;
    branches: Set<string>;
  };
  const acc = new Map<string | null, Acc>();
  const at = (courseId: string | null): Acc => {
    let a = acc.get(courseId);
    if (!a)
      acc.set(
        courseId,
        (a = {
          earned: 0,
          pay: 0,
          commission: 0,
          message: 0,
          pending: 0,
          branches: new Set(),
        }),
      );
    return a;
  };
  for (const l of chosen?.lines ?? []) {
    const v = l.earnedInPeriodVnd ?? 0;
    if (v === 0) continue;
    const a = at(l.courseId);
    a.earned += v;
    a.branches.add(l.branchId);
  }
  for (const c of flows.courseCosts) {
    if (c.month !== input.month) continue;
    const a = at(c.courseId);
    a.pay += c.payApprovedVnd;
    a.commission += c.commissionApprovedVnd;
    a.pending += c.payDraftVnd + c.commissionDraftVnd + c.commissionUnfiledVnd;
    a.branches.add(c.branchId);
  }
  for (const m of flows.messages) {
    if (m.month !== input.month || (m.costVnd === 0 && m.messageCount === 0))
      continue;
    const a = at(m.courseId);
    a.message += m.costVnd;
    a.branches.add(m.branchId);
  }
  const courses: CourseMargin[] = [...acc.entries()]
    .filter(
      ([, a]) =>
        a.earned !== 0 ||
        a.pay !== 0 ||
        a.commission !== 0 ||
        a.message !== 0 ||
        a.pending !== 0,
    )
    .map(([courseId, a]) => ({
      courseId,
      courseName: courseId === null ? null : (names.get(courseId) ?? null),
      earnedVnd: a.earned,
      payVnd: a.pay,
      commissionVnd: a.commission,
      messageVnd: a.message,
      marginVnd: a.earned - a.pay - a.commission - a.message,
      pendingVnd: a.pending,
      provisional: [...a.branches].some(
        (b) => chosenMonth?.byBranch[b]?.provisional ?? false,
      ),
    }))
    .sort((x, y) => {
      if ((x.courseId === null) !== (y.courseId === null))
        return x.courseId === null ? 1 : -1;
      return (
        y.marginVnd - x.marginVnd ||
        (x.courseName ?? "").localeCompare(y.courseName ?? "", "vi") ||
        ((x.courseId ?? "") < (y.courseId ?? "") ? -1 : 1)
      );
    });

  return {
    month: input.month,
    currentMonth: input.currentMonth,
    branches,
    months,
    courses,
    noPriceCount: chosen?.totals.noPriceCount ?? 0,
  };
}
