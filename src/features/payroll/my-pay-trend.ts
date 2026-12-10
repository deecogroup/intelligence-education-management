// The trend on "Lương của tôi" (issue #327): the teacher's last six approved months, oldest first, one total per month
// (the branch parts stay in the list below), and the change of the latest month against the one before. Pure: it only
// reshapes the rows `listMyPayStatements` returns (approved statements, own only), so a draft can never get in here.
import { periodChange, type PeriodChange } from "@/components/charts/figures";
import type { MyPayPeriod } from "./my-pay";

/** The trend shows this many months (AC1). */
export const MY_PAY_TREND_MONTHS = 6;

export type MyPayBar = { periodId: string; startsOn: string; endsOn: string; totalVnd: number };
export type MyPayTrend = { bars: MyPayBar[]; /** Latest against the one before; null with a single month. */ change: PeriodChange | null };

/** `newestFirst` as `listMyPayStatements` returns it. Null when there is no month (no chart, the empty state shows). */
export function myPayTrend(newestFirst: readonly MyPayPeriod[], limit = MY_PAY_TREND_MONTHS): MyPayTrend | null {
  const recent = newestFirst.slice(0, limit);
  if (recent.length === 0) return null;
  const bars = recent.map((p) => ({ periodId: p.periodId, startsOn: p.startsOn, endsOn: p.endsOn, totalVnd: p.totalVnd })).reverse();
  const [latest, before] = recent;
  return { bars, change: before ? periodChange(latest.totalVnd, before.totalVnd) : null };
}
