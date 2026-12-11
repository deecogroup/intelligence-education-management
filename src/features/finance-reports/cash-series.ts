// Cash collected report (issue #322, #385, docs/specs/reports.md section 6): the series registry. One entry
// per figure; the tiles, the monthly columns and the folded table follow it. Cash is the column series; refunds
// join it only when of similar size, else a tile; net, transfers (a count, carried tuition is never cash) and
// pauses (a count) are tiles. Fills are solid; only a second bar series carries a pattern.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { PaymentMethod } from "@/db/schema";
import type { CashFigures } from "./cash-model";

export type CashSeriesKey = "collected" | "refund" | "net" | "transfers" | "pausesStarted";
/** The list behind a figure: the refunds, transfers or pauses list of the page; null = no list exists (plain text). */
export type CashDrill = "refunds" | "transfers" | "pauses" | null;

export type CashSeries = {
  key: CashSeriesKey;
  /** i18n key under cashReport.charts.series (the short chart label); the tile label is cashReport.tiles.<key>. */
  i18nKey: CashSeriesKey;
  color: ChartColor;
  /** Solid for the first series of a chart and for every tile; a pattern only for a second or later bar series (reports.md section 6). */
  pattern: ChartPattern;
  unit: "money" | "count";
  value: (f: CashFigures) => number;
  /** A bar of the monthly trend (refunds only when of similar size to cash: `refundSharesTrend`). */
  chart: boolean;
  /** Whether a rise is welcome (true), unwelcome (false) or neither (null): the colour of the change chip. */
  moreIsBetter: boolean | null;
  drill: CashDrill;
};

/** The tiles, in order. Transfers count the transfers (their out side: each transfer has exactly one); the carried amounts are in the folded table. */
export const CASH_SERIES: readonly CashSeries[] = [
  {
    key: "collected",
    i18nKey: "collected",
    color: "chart-1",
    pattern: "solid",
    unit: "money",
    value: (f) => f.collectedVnd,
    chart: true,
    moreIsBetter: true,
    drill: null,
  },
  {
    key: "refund",
    i18nKey: "refund",
    color: "chart-3",
    pattern: "diagonal",
    unit: "money",
    value: (f) => f.refundVnd,
    chart: true,
    moreIsBetter: false,
    drill: "refunds",
  },
  {
    key: "net",
    i18nKey: "net",
    color: "chart-2",
    pattern: "solid",
    unit: "money",
    value: (f) => f.netVnd,
    chart: false,
    moreIsBetter: true,
    drill: null,
  },
  {
    key: "transfers",
    i18nKey: "transfers",
    color: "chart-neutral",
    pattern: "solid",
    unit: "count",
    value: (f) => f.transferOutCount,
    chart: false,
    moreIsBetter: null,
    drill: "transfers",
  },
  {
    key: "pausesStarted",
    i18nKey: "pausesStarted",
    color: "chart-neutral",
    pattern: "solid",
    unit: "count",
    value: (f) => f.pausesStarted,
    chart: false,
    moreIsBetter: null,
    drill: "pauses",
  },
];

export const CASH_CHART_SERIES = CASH_SERIES.filter((s) => s.chart);

/** Payment methods in the order of the table, with the figure each reads. */
export const CASH_METHODS: readonly PaymentMethod[] = ["cash", "bank_transfer", "card", "other"];
