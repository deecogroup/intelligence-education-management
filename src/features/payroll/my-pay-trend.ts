// The trend on "Lương của tôi" (issue #327): the teacher's last six approved months, oldest first, one total per month
// (the branch parts stay in the list below), and the change of the latest month against the one before. Pure: it only
// reshapes the rows `listMyPayStatements` returns (approved statements, own only), so a draft can never get in here.
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import type { MyPayPeriod } from "./my-pay";

/** The trend shows this many months (AC1). */
export const MY_PAY_TREND_MONTHS = 6;

export type MyPayBar = { periodId: string; startsOn: string; endsOn: string; totalVnd: number };
export type MyPayTrend = { bars: MyPayBar[]; /** Latest against the one before; null with a single month. */ change: PeriodChange | null };

/**
 * The short label under each bar: `dd/MM`, or `dd/MM/yy` on ALL bars when the first and last fall in different years
 * (the chart axis is the only place the two-digit year is allowed). Aria labels and the table keep `dd/MM/yyyy`.
 */
export function myPayBarLabels(bars: readonly Pick<MyPayBar, "startsOn">[]): string[] {
  const crossesYear = bars.length > 1 && bars[0].startsOn.slice(0, 4) !== bars[bars.length - 1].startsOn.slice(0, 4);
  return bars.map((b) => {
    const [y, m, d] = b.startsOn.split("-");
    return crossesYear ? `${d}/${m}/${y.slice(2)}` : `${d}/${m}`;
  });
}

/** `newestFirst` as `listMyPayStatements` returns it. Null when there is no month (no chart, the empty state shows). */
export function myPayTrend(newestFirst: readonly MyPayPeriod[], limit = MY_PAY_TREND_MONTHS): MyPayTrend | null {
  const recent = newestFirst.slice(0, limit);
  if (recent.length === 0) return null;
  const bars = recent.map((p) => ({ periodId: p.periodId, startsOn: p.startsOn, endsOn: p.endsOn, totalVnd: p.totalVnd })).reverse();
  const [latest, before] = recent;
  return { bars, change: before ? periodChange(latest.totalVnd, before.totalVnd) : null };
}

export type MyPayBranchTotal = { branchId: string; branchName: string; totalVnd: number; /** Latest month in the window with a part at this branch (the drill-down target). */ periodId: string };

/** Per-branch totals over the same months as the trend (newest first in, as `listMyPayStatements`); largest first. */
export function myPayBranchTotals(newestFirst: readonly MyPayPeriod[], limit = MY_PAY_TREND_MONTHS): MyPayBranchTotal[] {
  const byBranch = new Map<string, MyPayBranchTotal>();
  for (const p of newestFirst.slice(0, limit)) {
    for (const part of p.parts) {
      const row = byBranch.get(part.branchId) ?? { branchId: part.branchId, branchName: part.branchName, totalVnd: 0, periodId: p.periodId };
      row.totalVnd += part.totalVnd;
      byBranch.set(part.branchId, row);
    }
  }
  return [...byBranch.values()].sort((a, b) => b.totalVnd - a.totalVnd || a.branchName.localeCompare(b.branchName, "vi"));
}
