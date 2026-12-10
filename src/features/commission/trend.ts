// Commission overview trend (issue #325): types, pure derivations and link builders. The cards, the charts, the
// bar lists and the folded tables all read `monthlyFigures` / `branchFigures` / `personFigures` over ONE trend read
// (`getCommissionTrend`), so they cannot differ. Every month is lines by `earned_on` (the figures of #152), split by
// where the line stands: on an approved statement, on a draft statement, or on no statement yet. No money is
// formatted here.
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import { addMonths } from "./form";
import { toggleHidden, type CommissionStage } from "./series";

export const TREND_MONTHS = 6;

/** The six months ending at `month`, oldest first. */
export const trendMonths = (month: string, count = TREND_MONTHS): string[] => Array.from({ length: count }, (_, i) => addMonths(month, i - (count - 1)));

export type TrendLineRow = {
  month: string;
  branchId: string;
  /** null for sales: their rows are summed per month and branch, never per person. */
  salesUserId: string | null;
  /** `own`: a salesperson's lines, not split by status (they never see a draft statement). */
  stage: CommissionStage | "own";
  baseVnd: number;
  amountVnd: number;
  lineCount: number;
};

export type TrendStatementRow = {
  month: string;
  branchId: string;
  status: "draft" | "approved";
  statementCount: number;
  tierBonusVnd: number;
  /** Lines plus tier bonus: the statements' own total, as on the statements list. */
  totalVnd: number;
};

export type CommissionTrend = {
  months: string[];
  lines: TrendLineRow[];
  statements: TrendStatementRow[];
};

export type MonthFigures = {
  month: string;
  approvedVnd: number;
  draftVnd: number;
  unfiledVnd: number;
  /** approved + draft + unfiled: the month's commission as the team table totals it. */
  totalVnd: number;
  baseVnd: number;
  lineCount: number;
  tierApprovedVnd: number;
  tierDraftVnd: number;
  /** Totals of the statements of the month (lines and tier bonus), by status. */
  statementApprovedVnd: number;
  statementDraftVnd: number;
  statementApprovedCount: number;
  statementDraftCount: number;
};

const sum = <T>(rows: readonly T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0);

/** One entry per month of the trend, for the branches in `branchIds` (default: every branch of the read). */
export function monthlyFigures(trend: CommissionTrend, branchIds?: readonly string[]): MonthFigures[] {
  const inScope = (r: { branchId: string }) => !branchIds || branchIds.includes(r.branchId);
  return trend.months.map((month) => {
    const lines = trend.lines.filter((r) => r.month === month && inScope(r));
    const st = trend.statements.filter((r) => r.month === month && inScope(r));
    const stage = (s: TrendLineRow["stage"]) => sum(lines.filter((r) => r.stage === s), (r) => r.amountVnd);
    const approved = st.filter((r) => r.status === "approved");
    const draft = st.filter((r) => r.status === "draft");
    return {
      month,
      approvedVnd: stage("approved"),
      draftVnd: stage("draft"),
      unfiledVnd: stage("unfiled"),
      totalVnd: sum(lines, (r) => r.amountVnd),
      baseVnd: sum(lines, (r) => r.baseVnd),
      lineCount: sum(lines, (r) => r.lineCount),
      tierApprovedVnd: sum(approved, (r) => r.tierBonusVnd),
      tierDraftVnd: sum(draft, (r) => r.tierBonusVnd),
      statementApprovedVnd: sum(approved, (r) => r.totalVnd),
      statementDraftVnd: sum(draft, (r) => r.totalVnd),
      statementApprovedCount: sum(approved, (r) => r.statementCount),
      statementDraftCount: sum(draft, (r) => r.statementCount),
    };
  });
}

export const stageValue = (stage: CommissionStage, f: MonthFigures): number => (stage === "approved" ? f.approvedVnd : stage === "draft" ? f.draftVnd : f.unfiledVnd);

/** A chart has something to draw: a figure other than 0 in some month for a shown series. */
export const hasFigures = (figures: readonly MonthFigures[], stages: readonly CommissionStage[]): boolean => figures.some((f) => stages.some((s) => stageValue(s, f) !== 0));

export type TeamCards = { total: PeriodChange; base: PeriodChange; lines: PeriodChange; tier: PeriodChange };

/** The cards' change: the selected month against the one before it (both inside the six months). */
export function cardChanges(figures: readonly MonthFigures[]): TeamCards {
  const cur = figures[figures.length - 1];
  const prev = figures[figures.length - 2];
  return {
    total: periodChange(cur?.totalVnd ?? 0, prev?.totalVnd ?? 0),
    base: periodChange(cur?.baseVnd ?? 0, prev?.baseVnd ?? 0),
    lines: periodChange(cur?.lineCount ?? 0, prev?.lineCount ?? 0),
    tier: periodChange(cur?.tierApprovedVnd ?? 0, prev?.tierApprovedVnd ?? 0),
  };
}

export type BranchFigures = { branchId: string; approvedVnd: number; draftVnd: number; unfiledVnd: number; totalVnd: number };

/** One entry per branch of `branchIds` (in that order) for `month`. */
export function branchFigures(trend: CommissionTrend, month: string, branchIds: readonly string[]): BranchFigures[] {
  return branchIds.map((branchId) => {
    const f = monthlyFigures({ ...trend, months: [month] }, [branchId])[0];
    return { branchId, approvedVnd: f.approvedVnd, draftVnd: f.draftVnd, unfiledVnd: f.unfiledVnd, totalVnd: f.totalVnd };
  });
}

export type PersonFigures = { approvedVnd: number; draftVnd: number; unfiledVnd: number; totalVnd: number };

/** One person at one branch in `month`, split by where their lines stand. */
export function personFigures(trend: CommissionTrend, month: string, branchId: string, salesUserId: string): PersonFigures {
  const rows = trend.lines.filter((r) => r.month === month && r.branchId === branchId && r.salesUserId === salesUserId);
  const stage = (s: TrendLineRow["stage"]) => sum(rows.filter((r) => r.stage === s), (r) => r.amountVnd);
  return { approvedVnd: stage("approved"), draftVnd: stage("draft"), unfiledVnd: stage("unfiled"), totalVnd: sum(rows, (r) => r.amountVnd) };
}

/** The amount of a person or a branch includes something that is not approved. */
export const hasProvisional = (f: { draftVnd: number; unfiledVnd: number }): boolean => f.draftVnd !== 0 || f.unfiledVnd !== 0;

// ---------------------------------------------------------------------------------------------
// A salesperson's own figures: approved statements by month, plus the lines of each month (the running total).
// ---------------------------------------------------------------------------------------------

export type OwnMonthFigures = {
  month: string;
  /** Totals of their own approved statements of the month (a draft is never part of it). */
  approvedStatementVnd: number;
  /** Their own lines earned in the month: the running total while the month is open. */
  runningVnd: number;
  baseVnd: number;
  lineCount: number;
};

export function ownMonthlyFigures(trend: CommissionTrend): OwnMonthFigures[] {
  return trend.months.map((month) => {
    const lines = trend.lines.filter((r) => r.month === month);
    return {
      month,
      approvedStatementVnd: sum(
        trend.statements.filter((r) => r.month === month && r.status === "approved"),
        (r) => r.totalVnd,
      ),
      runningVnd: sum(lines, (r) => r.amountVnd),
      baseVnd: sum(lines, (r) => r.baseVnd),
      lineCount: sum(lines, (r) => r.lineCount),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Links. Every figure opens the rows behind it, as the existing screens do; a value of 0 or less is never a link.
// ---------------------------------------------------------------------------------------------

const COMMISSION = "/staff/commission";
const STATEMENTS = "/staff/commission/statements";

export type TrendView = { month: string; currentMonth: string; branchId: string | null; hide: readonly CommissionStage[] };

function query(p: Record<string, string | null | undefined | readonly string[]>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) {
    const text = typeof v === "string" ? v : v ? v.join(",") : "";
    if (text) s.set(k, text);
  }
  const q = s.toString().replace(/%2C/g, ",");
  return q ? `?${q}` : "";
}

/** The overview of a month (the page itself), keeping the branch filter and the hidden series. */
export const overviewHref = (p: { month: string; branchId?: string | null; hide?: readonly CommissionStage[] }): string => `${COMMISSION}${query({ month: p.month, branch: p.branchId, hide: p.hide })}`;

/** The statements of a month (the statements list of #153), for one branch or the filter's branches. */
export const statementsHref = (p: { month: string; branchId?: string | null }): string => `${STATEMENTS}${query({ month: p.month, branch: p.branchId })}`;

/**
 * A trend bar opens what is behind it: the statements of that month for an approved or draft amount, the overview of
 * that month for commission not on a statement yet (its lines are per salesperson there). null for a value of 0 or
 * less, and for the overview already shown.
 */
export function trendBarHref(stage: CommissionStage, month: string, value: number, view: TrendView): string | null {
  if (value <= 0) return null;
  if (stage === "unfiled") return month === view.month ? null : overviewHref({ month, branchId: view.branchId, hide: view.hide });
  return statementsHref({ month, branchId: view.branchId });
}

/** A branch bar of the comparison: statements of that branch (approved, draft) or that branch's overview (not filed); null for 0. */
export function branchBarHref(stage: CommissionStage, branchId: string, value: number, view: Pick<TrendView, "month" | "hide">): string | null {
  if (value <= 0) return null;
  return stage === "unfiled" ? overviewHref({ month: view.month, branchId, hide: view.hide }) : statementsHref({ month: view.month, branchId });
}

/** A ranking row opens that person's commission lines of the month (the existing drill-down); null for an amount of 0 or less. */
export function personLinesHref(p: { month: string; branchId?: string | null; salesUserId: string; amount: number }): string | null {
  if (p.amount <= 0) return null;
  return `${COMMISSION}${query({ month: p.month, branch: p.branchId, salesUserId: p.salesUserId })}#commission-lines`;
}

/** The legend item of `key`: this page with that series toggled in `hide=`; null for the last visible series. */
export function legendHref(view: TrendView, key: CommissionStage): string | null {
  const next = toggleHidden(view.hide, key);
  return next ? overviewHref({ month: view.month, branchId: view.branchId, hide: next }) : null;
}
