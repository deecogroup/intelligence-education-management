// Promotion usage report (issue #166, ADR 0014): chart data. Pure. Every value is summed from the same branch rows
// the folded tables show, so cards, charts and tables cannot differ. No money is formatted here.
import { periodChange, type PeriodChange } from "@/features/finance-reports/pay-commission-chart";
import { promotionQuery } from "./params";
import type { DiscountType, PromotionFigures, PromotionRow, PromotionUse, ReferralStep } from "./model";
import { PROMOTION_CARDS, type PromotionCard } from "./series";

export const PROMOTION_PAGE = "/staff/reports/promotions";
const branchRows = (rows: readonly PromotionRow[]) => rows.filter((r) => r.branchId !== null);

export type ValueGroup = { key: string; figures: PromotionFigures };

/** One group per month of the range (the branches' rows summed); a month without rows is zeros. */
export function monthlyGroups(months: readonly string[], rows: readonly PromotionRow[], zero: () => PromotionFigures, merge: (into: PromotionFigures, from: PromotionFigures) => void): ValueGroup[] {
  const own = branchRows(rows);
  return months.map((m) => {
    const figures = zero();
    for (const r of own) if (r.month === m) merge(figures, r);
    return { key: m, figures };
  });
}

/** One group per branch over the whole range. */
export function branchGroups(branches: readonly { id: string }[], rows: readonly PromotionRow[], zero: () => PromotionFigures, merge: (into: PromotionFigures, from: PromotionFigures) => void): ValueGroup[] {
  const own = branchRows(rows);
  return branches.map((b) => {
    const figures = zero();
    for (const r of own) if (r.branchId === b.id) merge(figures, r);
    return { key: b.id, figures };
  });
}

export type PromotionCardValue = { card: PromotionCard; value: number; change: PeriodChange };
export function promotionCards(total: PromotionFigures, previous: PromotionFigures): PromotionCardValue[] {
  return PROMOTION_CARDS.map((card) => ({ card, value: card.value(total), change: periodChange(card.value(total), card.value(previous)) }));
}

type View = { branchId: string | null; from: string; to: string };

/**
 * Where a bar, card or row opens: the page narrowed to `month` (or the view's range) and the given filters, at the
 * anchor of the list it opens. null when the value is 0 (an empty list is not worth a link).
 */
export function promotionDrillHref(list: "discounts" | "referrals" | "promotions", value: number, view: View, f: { month?: string | null; branchId?: string | null; type?: DiscountType | null; promotionId?: string | null; ref?: ReferralStep | null } = {}): string | null {
  if (value <= 0) return null;
  return `${PROMOTION_PAGE}${promotionQuery({ branchId: f.branchId === undefined ? view.branchId : f.branchId, from: f.month ?? view.from, to: f.month ?? view.to, type: f.type, promotionId: f.promotionId, ref: f.ref })}#promo-detail-${list}`;
}

/** Promotions ranked by one measure, largest first (ties by name, then id), only those with a value; the first `limit`. */
export function rankPromotions(uses: readonly PromotionUse[], by: "timesUsed" | "amountVnd", limit: number): { top: PromotionUse[]; rest: { count: number; value: number } | null; total: number } {
  const sorted = [...uses].filter((u) => u[by] > 0).sort((a, b) => b[by] - a[by] || (a.name ?? "").localeCompare(b.name ?? "", "vi") || ((a.promotionId ?? "") < (b.promotionId ?? "") ? -1 : 1));
  const rest = sorted.slice(limit);
  return { top: sorted.slice(0, limit), rest: rest.length ? { count: rest.length, value: rest.reduce((n, u) => n + u[by], 0) } : null, total: sorted.reduce((n, u) => n + u[by], 0) };
}

/** Whole percent of `total`; null when the total is 0 (never a share of nothing). */
export function sharePercent(value: number, total: number): number | null {
  return total > 0 ? Math.round((value * 100) / total) : null;
}

export const SIMILAR_MAGNITUDE = 5;
export const MAX_TREND_LINES = 3;

/**
 * The series that share one trend (docs/design/report-dashboards.md section 4: at most three, similar size, one unit):
 * those whose monthly peak is at least a fifth of the highest peak, the largest total first, the first three. The rest
 * stay in the breakdown panels. None when nothing happened.
 */
export function pickTrendSeries<S extends { key: string; value: (f: PromotionFigures) => number }>(series: readonly S[], groups: readonly ValueGroup[]): { shown: S[]; dropped: S[] } {
  const stats = series.map((s) => ({ s, peak: Math.max(0, ...groups.map((g) => s.value(g.figures))), total: groups.reduce((n, g) => n + s.value(g.figures), 0) }));
  const top = Math.max(0, ...stats.map((x) => x.peak));
  if (top === 0) return { shown: [], dropped: [] };
  const similar = stats.filter((x) => x.peak > 0 && x.peak * SIMILAR_MAGNITUDE >= top).sort((a, b) => b.total - a.total || series.indexOf(a.s) - series.indexOf(b.s));
  const shown = similar.slice(0, MAX_TREND_LINES).map((x) => x.s);
  return { shown: series.filter((s) => shown.includes(s)), dropped: stats.filter((x) => x.peak > 0 && !shown.includes(x.s)).map((x) => x.s) };
}
