// Commission overview trend (issue #325): types, pure derivations and link builders. The cards, the charts, the
// bar lists and the folded tables all read `monthlyFigures` / `branchFigures` / `personFigures` over ONE trend read
// (`getCommissionTrend`), so they cannot differ. Every month is lines by `earned_on` (the figures of #152), split by
// where the line stands: on an approved statement, on a draft statement, or on no statement yet. No money is
// formatted here.
import { addMonths } from "./form";
import type { CommissionStage } from "./series";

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

/** The period of `count` months ending with the last month of `figures`, and the `count` months before it (the change chips). */
export function splitPeriod<T>(figures: readonly T[], count: number): { current: T[]; previous: T[] } {
  const current = figures.slice(Math.max(0, figures.length - count));
  const previous = figures.slice(Math.max(0, figures.length - 2 * count), figures.length - current.length);
  return { current, previous };
}

/** Sum of the amounts of a run of months (all fields are money or counts). */
export function sumFigures(figures: readonly MonthFigures[]): Omit<MonthFigures, "month"> {
  const add = (f: (m: MonthFigures) => number) => sum(figures, f);
  return {
    approvedVnd: add((m) => m.approvedVnd),
    draftVnd: add((m) => m.draftVnd),
    unfiledVnd: add((m) => m.unfiledVnd),
    totalVnd: add((m) => m.totalVnd),
    baseVnd: add((m) => m.baseVnd),
    lineCount: add((m) => m.lineCount),
    tierApprovedVnd: add((m) => m.tierApprovedVnd),
    tierDraftVnd: add((m) => m.tierDraftVnd),
    statementApprovedVnd: add((m) => m.statementApprovedVnd),
    statementDraftVnd: add((m) => m.statementDraftVnd),
    statementApprovedCount: add((m) => m.statementApprovedCount),
    statementDraftCount: add((m) => m.statementDraftCount),
  };
}

export type BranchFigures = { branchId: string; approvedVnd: number; draftVnd: number; unfiledVnd: number; totalVnd: number };

/** One entry per branch of `branchIds` (in that order) for the month or the months given (a period). */
export function branchFigures(trend: CommissionTrend, months: string | readonly string[], branchIds: readonly string[]): BranchFigures[] {
  const list = typeof months === "string" ? [months] : months;
  return branchIds.map((branchId) => {
    const f = sumFigures(monthlyFigures({ ...trend, months: [...list] }, [branchId]));
    return { branchId, approvedVnd: f.approvedVnd, draftVnd: f.draftVnd, unfiledVnd: f.unfiledVnd, totalVnd: f.totalVnd };
  });
}

export type PersonFigures = { approvedVnd: number; draftVnd: number; unfiledVnd: number; totalVnd: number };

/** One person at one branch in the month or months given (a period), split by where their lines stand. */
export function personFigures(trend: CommissionTrend, months: string | readonly string[], branchId: string, salesUserId: string): PersonFigures {
  const list = typeof months === "string" ? [months] : months;
  const rows = trend.lines.filter((r) => list.includes(r.month) && r.branchId === branchId && r.salesUserId === salesUserId);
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
  /** Number of their own approved statements of the month. */
  statementCount: number;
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
      statementCount: sum(
        trend.statements.filter((r) => r.month === month && r.status === "approved"),
        (r) => r.statementCount,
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

/** What a link on these pages keeps: the period (last month and length), the branch filter. */
export type TrendView = { month: string; count: number; currentMonth: string; branchId: string | null };

function query(p: Record<string, string | number | null | undefined>): string {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(p)) if (v !== undefined && v !== null && v !== "") s.set(k, String(v));
  const q = s.toString();
  return q ? `?${q}` : "";
}

/** The overview of a period (the page itself), keeping the branch filter. `months` is omitted for the default so a link stays short. */
export const overviewHref = (p: { month: string; months?: number | null; branchId?: string | null }): string => `${COMMISSION}${query({ month: p.month, months: p.months, branch: p.branchId })}`;

/** The statements of a month (the statements list of #153), for one branch or the filter's branches; the period is kept in `months`. */
export const statementsHref = (p: { month: string; months?: number | null; branchId?: string | null }): string => `${STATEMENTS}${query({ month: p.month, months: p.months, branch: p.branchId })}`;

/** A trend month opens the statements of that month when it has approved or draft commission, else null (a month with only unfiled commission has no statement to open). */
export function monthHref(month: string, f: Pick<MonthFigures, "approvedVnd" | "draftVnd">, view: TrendView): string | null {
  if (f.approvedVnd <= 0 && f.draftVnd <= 0) return null;
  return statementsHref({ month, months: view.count, branchId: view.branchId });
}

/** A branch row opens that branch's overview of the same period; null for an amount of 0 or less, and when the branch is already the filter. */
export function branchRowHref(branchId: string, amount: number, view: TrendView): string | null {
  if (amount <= 0 || view.branchId === branchId) return null;
  return overviewHref({ month: view.month, months: view.count, branchId });
}

/** A ranking row opens that person's commission lines of the period (the existing drill-down); null for an amount of 0 or less. */
export function personLinesHref(p: { month: string; months?: number | null; branchId?: string | null; salesUserId: string; amount: number }): string | null {
  if (p.amount <= 0) return null;
  return `${COMMISSION}${query({ month: p.month, months: p.months, branch: p.branchId, salesUserId: p.salesUserId })}#commission-lines`;
}
