import Link from "next/link";
import { useTranslations } from "next-intl";
import { BarList, type BarListItem } from "@/components/charts/bar-list";
import { DashboardPanel, PanelGrid } from "@/components/charts/dashboard-panel";
import { changeText, compactVnd, type PeriodChange } from "@/components/charts/figures";
import { deltaTone, KpiRow, KpiTile, type KpiDelta } from "@/components/charts/kpi-tile";
import { TrendLine, type LineStyle, type MarkerShape, type TrendLineGroup, type TrendLineSeries } from "@/components/charts/trend-line";
import { monthsBetween } from "@/features/finance-reports/cash-params";
import { previousMonthRange } from "@/features/finance-reports/pay-commission-chart";
import { branchGroups, monthlyGroups, pickTrendSeries, promotionCards, promotionDrillHref, rankPromotions, sharePercent } from "@/features/promotion-reports/chart";
import { DISCOUNT_TYPES, emptyFigures, mergeFigures, type PromotionFigures, type PromotionRow, type PromotionUse } from "@/features/promotion-reports/model";
import { DISCOUNT_TYPE_SERIES, REFERRAL_SERIES, type PromotionCard } from "@/features/promotion-reports/series";
import { formatVnd } from "@/lib/format/money";

// Reports > Promotions as an analytics dashboard (issue #166, docs/specs/reports.md): figure cards with the change against
// the previous period and a sparkline, the money trend (discounts by type as grouped bars: first series solid, the others
// patterned), the referral trend (counts), breakdown panels (type, referral funnel, promotions by times used and by total
// discount, branches for readers of more than one branch), then the tables folded away as the text alternative. Server
// components, no client state. Money is compact on cards and bars, full in accessible names and the tables. Every figure
// comes from the same permitted rows as the tables; every bar, card and row with a value opens the rows behind it.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });
const TOP_PROMOTIONS = 5;
type View = { branchId: string | null; from: string; to: string };

export function PromotionCharts({ rows, total, previous, promotions, branches, showBranch, view, currentMonth, tables, tableHref, tableOpen }: { rows: PromotionRow[]; total: PromotionFigures; previous: PromotionFigures; promotions: PromotionUse[]; branches: { id: string; name: string }[]; showBranch: boolean; view: View; currentMonth: string; tables: React.ReactNode; tableHref: string; tableOpen: boolean }) {
  const t = useTranslations("promotionReport");
  const r = useTranslations("reportDashboard");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortMonth = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  const short = (n: number) => {
    const c = compactVnd(n);
    return t(`charts.compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
  };
  const months = monthsBetween(view.from, view.to);
  const prev = previousMonthRange(view.from, view.to);
  const open = (m: string) => m === currentMonth;
  const provisional = months.some(open);
  const merge = mergeFigures;
  const monthly = monthlyGroups(months, rows, emptyFigures, merge);
  const label = (key: string) => t(`tiles.${key as "discountVnd"}`);
  const cardText = (c: PromotionCard, n: number) => (c.unit === "money" ? short(n) : number.format(n));
  const cardFull = (c: PromotionCard, n: number) => (c.unit === "money" ? formatVnd(n) : t("count", { count: n }));
  const delta = (c: PromotionCard, ch: PeriodChange): KpiDelta => {
    const x = changeText(ch);
    if (x.kind === "previousZero") return { direction: "previousZero", text: r("previousZero"), srText: r("srPreviousZero"), tone: "neutral" };
    if (x.kind === "none") return { direction: "flat", text: r("deltaPercent", { sign: "", percent: 0 }), srText: r("srFlat"), tone: "neutral" };
    const percent = number.format(x.percent);
    return { direction: x.kind, text: r("deltaPercent", { sign: x.kind === "up" ? "+" : "−", percent }), srText: r(x.kind === "up" ? "srUp" : "srDown", { amount: cardFull(c, x.change), percent }), tone: deltaTone(x.kind, c.moreIsBetter) };
  };
  const cards = promotionCards(total, previous);
  const lastTile = cards.length - 1;
  const tileNode = (cv: (typeof cards)[number], i: number) => {
    const c = cv.card;
    const spark = months.length > 1 ? monthly.map((g) => c.value(g.figures)) : [];
    const node = (
      <KpiTile
        key={c.key}
        testId={`promo-kpi-${c.key}`}
        label={label(c.key)}
        note={c.drill === "referrals" ? t("tiles.referralNote") : undefined}
        value={cardText(c, cv.value)}
        valueFull={t("tiles.tileName", { label: t(`tiles.full.${c.key}`), amount: cardFull(c, cv.value) })}
        delta={delta(c, cv.change)}
        spark={spark.length >= 2 ? spark : undefined}
        sparkLabel={spark.length >= 2 ? r("sparkSummary", { count: spark.length, from: cardText(c, spark[0]), to: cardText(c, spark[spark.length - 1]) }) : undefined}
        provisionalLabel={provisional ? r("provisional") : undefined}
        href={promotionDrillHref(c.drill, cv.value, view, { ref: c.ref })}
      />
    );
    // Five tiles: the last one fills the phone row instead of leaving a hole.
    return i === lastTile ? (
      <div key={c.key} className="col-span-2 flex flex-col *:flex-1 lg:col-span-1">
        {node}
      </div>
    ) : (
      node
    );
  };

  // Trends: at most three series of similar size and one unit per chart (report-dashboards.md section 4). The money trend
  // shows the leading discount types; the smaller ones stay in the "by type" panel. Each month label is one link to that month's rows.
  const LOOKS: { line: LineStyle; marker: MarkerShape }[] = [
    { line: "solid", marker: "circle" },
    { line: "dashed", marker: "square" },
    { line: "dotted", marker: "diamond" },
  ];
  const monthTiny = (key: string) => {
    const many = months.length > 8;
    return t(many ? "charts.monthNumber" : key === months[0] || key.endsWith("-01") ? "charts.monthTinyYear" : "charts.monthTiny", { month: Number(key.slice(5)), year: key.slice(2, 4) });
  };
  const moneyPick = pickTrendSeries(DISCOUNT_TYPE_SERIES, monthly);
  const moneyLines: TrendLineSeries[] = moneyPick.shown.map((s, i) => ({ key: s.key, label: t(`types.${s.key}`), color: s.color, ...LOOKS[i], area: i === 0 }));
  const moneyGroups: TrendLineGroup[] = monthly.map((g) => {
    const note = open(g.key) ? t("charts.currentMonthOpen") : undefined;
    const monthTotal = g.figures.discountVnd;
    return {
      key: g.key,
      shortLabel: monthTiny(g.key),
      note,
      current: open(g.key),
      href: promotionDrillHref("discounts", monthTotal, view, { month: g.key }),
      ariaLabel: `${monthText(g.key)}: ${moneyPick.shown.map((s) => t("charts.pointLabel", { series: t(`types.${s.key}`), amount: formatVnd(s.value(g.figures)) })).join("; ")}${note ? `. ${note}` : ""}`,
      testId: `promo-month-${g.key}`,
      points: moneyPick.shown.map((s) => ({ seriesKey: s.key, value: s.value(g.figures), valueText: short(s.value(g.figures)), provisional: open(g.key) })),
    };
  });
  const stepPick = pickTrendSeries(REFERRAL_SERIES, monthly);
  const stepLines: TrendLineSeries[] = stepPick.shown.map((s, i) => ({ key: s.key, label: t(`steps.${s.key}`), color: s.color, ...LOOKS[i], area: i === 0 }));
  const stepGroups: TrendLineGroup[] = monthly.map((g) => {
    const note = open(g.key) ? t("charts.currentMonthOpen") : undefined;
    return {
      key: g.key,
      shortLabel: monthTiny(g.key),
      note,
      current: open(g.key),
      href: g.figures.recorded > 0 ? promotionDrillHref("referrals", g.figures.recorded, view, { month: g.key }) : null,
      ariaLabel: `${monthText(g.key)}: ${stepPick.shown.map((s) => t("charts.countPointLabel", { series: t(`steps.${s.key}`), count: s.value(g.figures) })).join("; ")}${note ? `. ${note}` : ""}`,
      testId: `promo-referral-month-${g.key}`,
      points: stepPick.shown.map((s) => ({ seriesKey: s.key, value: s.value(g.figures), valueText: number.format(s.value(g.figures)), provisional: open(g.key) })),
    };
  });
  // Breakdowns.
  const typeItems: BarListItem[] = DISCOUNT_TYPES.filter((ty) => total.byTypeVnd[ty] > 0).map((ty) => {
    const amount = total.byTypeVnd[ty];
    const percent = sharePercent(amount, total.discountVnd) ?? 0;
    return { key: ty, label: t(`types.${ty}`), value: amount, valueText: t("charts.percentValue", { amount: short(amount), percent }), href: promotionDrillHref("discounts", amount, view, { type: ty }), ariaLabel: t("charts.shareLabel", { name: t(`types.${ty}`), percent, amount: formatVnd(amount) }), testId: `promo-type-${ty}` };
  });
  const funnelItems: BarListItem[] = REFERRAL_SERIES.map((s) => {
    const count = s.value(total);
    const percent = sharePercent(count, total.recorded) ?? 0;
    return { key: s.key, label: t(`steps.${s.key}`), value: count, valueText: t("charts.percentValue", { amount: number.format(count), percent }), pattern: s.pattern, href: promotionDrillHref("referrals", count, view, { ref: s.key }), ariaLabel: t("charts.shareCountLabel", { name: t(`steps.${s.key}`), percent, count }), testId: `promo-funnel-${s.key}` };
  });
  const promoName = (p: PromotionUse) => p.name ?? t("promotionUnknown");
  const promoItem = (p: PromotionUse, by: "timesUsed" | "amountVnd", denominator: number): BarListItem => ({
    key: `${by}-${p.promotionId}`,
    label: promoName(p),
    value: p[by],
    valueText: by === "timesUsed" ? t("charts.usedValue", { count: p.timesUsed }) : t("charts.percentValue", { amount: short(p.amountVnd), percent: sharePercent(p.amountVnd, denominator) ?? 0 }),
    href: p.promotionId ? promotionDrillHref("discounts", p[by], view, { promotionId: p.promotionId }) : null,
    ariaLabel: t("charts.usedLabel", { name: promoName(p), count: p.timesUsed, amount: formatVnd(p.amountVnd) }),
    testId: `promo-${by === "timesUsed" ? "used" : "amount"}-${p.promotionId}`,
  });
  const restItem = (by: "timesUsed" | "amountVnd", rest: { count: number; value: number }): BarListItem => ({
    key: `${by}-rest`,
    label: t("charts.promotionRest", { count: rest.count }),
    value: rest.value,
    valueText: by === "timesUsed" ? t("charts.usedValue", { count: rest.value }) : short(rest.value),
    href: null,
    ariaLabel: by === "timesUsed" ? t("charts.shareCountLabel", { name: t("charts.promotionRest", { count: rest.count }), percent: 0, count: rest.value }) : `${t("charts.promotionRest", { count: rest.count })}: ${formatVnd(rest.value)}`,
    testId: `promo-${by}-rest`,
  });
  const byUsed = rankPromotions(promotions, "timesUsed", TOP_PROMOTIONS);
  const byAmount = rankPromotions(promotions, "amountVnd", TOP_PROMOTIONS);
  const usedItems = [...byUsed.top.map((p) => promoItem(p, "timesUsed", byUsed.total)), ...(byUsed.rest ? [restItem("timesUsed", byUsed.rest)] : [])];
  const amountItems = [...byAmount.top.map((p) => promoItem(p, "amountVnd", byAmount.total)), ...(byAmount.rest ? [restItem("amountVnd", byAmount.rest)] : [])];
  const branchItems: BarListItem[] =
    showBranch && branches.length > 1
      ? branchGroups(branches, rows, emptyFigures, merge)
          .map((g, i) => {
            const amount = g.figures.discountVnd;
            const percent = sharePercent(amount, total.discountVnd) ?? 0;
            return { key: g.key, label: branches[i].name, value: amount, valueText: t("charts.percentValue", { amount: short(amount), percent }), href: promotionDrillHref("discounts", amount, view, { branchId: g.key }), ariaLabel: t("charts.shareLabel", { name: branches[i].name, percent, amount: formatVnd(amount) }), testId: `promo-chart-branch-${g.key}` };
          })
          .sort((a, b) => b.value - a.value)
      : [];
  const tableLink = (
    <Link href={tableHref} className="inline-flex min-h-touch items-center rounded-md px-1 text-sm font-medium text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">
      {t("charts.showTable")}
    </Link>
  );
  const hasDiscounts = total.discountVnd > 0;
  const hasReferrals = total.recorded > 0;

  return (
    <>
      <KpiRow testId="promo-totals">{cards.map(tileNode)}</KpiRow>

      <DashboardPanel
        testId="promo-trend"
        title={t("charts.trendTitle")}
        subtitle={t("charts.trendSubtitle", { from: shortMonth(view.from), to: shortMonth(view.to) })}
        helpLabel={r("help")}
        help={
          <div className="flex flex-col gap-2">
            <p data-testid="promo-previous-period">{t("charts.previousPeriod", { from: shortMonth(prev.from), to: shortMonth(prev.to) })}</p>
            <p>{t("charts.standardTypeHint")}</p>
            <p data-testid="promo-scope-note-types">{t("charts.scopeNoteTypes")}</p>
            {moneyPick.dropped.length > 0 ? <p>{t("charts.droppedTypes", { types: moneyPick.dropped.map((s) => t(`types.${s.key}`)).join(", ") })}</p> : null}
          </div>
        }
        actions={tableLink}
      >
        {moneyLines.length > 0 ? <TrendLine series={moneyLines} groups={moneyGroups} axisText={short} caption={t("charts.trendCaption")} testId="promo-chart" /> : <p className="text-sm text-muted-foreground">{t("charts.noDiscounts")}</p>}
      </DashboardPanel>

      <PanelGrid>
        {hasReferrals ? (
          <DashboardPanel testId="promo-referral-trend" title={t("charts.referralTrendTitle")} subtitle={t("charts.referralTrendSubtitle", { from: shortMonth(view.from), to: shortMonth(view.to) })} helpLabel={r("help")} help={
              <div className="flex flex-col gap-2">
                <p>{t("charts.referralNote")}</p>
                <p>{t("charts.scopeNoteReferrals")}</p>
                {stepPick.dropped.length > 0 ? <p>{t("charts.droppedSteps", { steps: stepPick.dropped.map((s) => t(`steps.${s.key}`)).join(", ") })}</p> : null}
              </div>
            }>
            <TrendLine series={stepLines} groups={stepGroups} axisText={(v) => number.format(v)} caption={t("charts.referralTrendCaption")} testId="promo-referral-chart" />
          </DashboardPanel>
        ) : null}
        {hasDiscounts ? (
          <DashboardPanel testId="promo-types" title={t("charts.typeTitle")} subtitle={t("charts.typeSubtitle")} helpLabel={r("help")} help={
              <div className="flex flex-col gap-2">
                <p>{t("charts.standardTypeHint")}</p>
                <p>{t("charts.scopeNoteTypes")}</p>
              </div>
            }>
            <BarList framed={false} items={typeItems} caption={t("charts.typeCaption")} testId="promo-chart-types" />
          </DashboardPanel>
        ) : null}
        {hasReferrals ? (
          <DashboardPanel testId="promo-funnel" title={t("charts.funnelTitle")} subtitle={t("charts.funnelSubtitle")} helpLabel={r("help")} help={
              <div className="flex flex-col gap-2">
                <p>{t("charts.referralNote")}</p>
                <p>{t("charts.scopeNoteReferrals")}</p>
              </div>
            }>
            <BarList framed={false} items={funnelItems} caption={t("charts.funnelCaption")} testId="promo-chart-funnel" />
          </DashboardPanel>
        ) : null}
        {usedItems.length > 0 ? (
          <DashboardPanel testId="promo-used" title={t("charts.usedTitle")} subtitle={t("charts.usedSubtitle")}>
            <BarList framed={false} items={usedItems} caption={t("charts.usedCaption")} testId="promo-chart-used" />
          </DashboardPanel>
        ) : null}
        {amountItems.length > 0 ? (
          <DashboardPanel testId="promo-amount" title={t("charts.amountTitle")} subtitle={t("charts.amountSubtitle")}>
            <BarList framed={false} items={amountItems} caption={t("charts.amountCaption")} testId="promo-chart-amount" />
          </DashboardPanel>
        ) : null}
        {branchItems.length > 0 && hasDiscounts ? (
          <DashboardPanel testId="promo-chart-branches" title={t("charts.branchTitle")} subtitle={t("charts.typeSubtitle")}>
            <BarList framed={false} items={branchItems} caption={t("charts.branchCaption")} testId="promo-chart-branches-list" />
          </DashboardPanel>
        ) : null}
      </PanelGrid>

      <details id="promo-data" open={tableOpen} className="group scroll-mt-4 rounded-xl border bg-card p-3 shadow-sm lg:p-5" data-testid="promo-data">
        <summary className="min-h-touch cursor-pointer text-sm font-medium text-primary-text lg:min-h-8">{t("charts.showTable")}</summary>
        <div className="flex flex-col gap-6 pt-2">{tables}</div>
      </details>
    </>
  );
}
