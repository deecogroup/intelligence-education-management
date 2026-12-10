// Series registry of the payroll charts (issue #326, docs/specs/reports.md section 6). One entry per measure; the
// figure cards, the charts, the legend and the folded table follow it. Approved and draft are two series side by side
// (never stacked); the draft series is provisional: grey with a pattern, and always carries its word.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { BranchPay, PeriodSummary } from "./overview-model";

export type PayrollSeriesKey = "approved" | "draft";

export type PayrollSeries = {
  /** Also the `hide=` value in the URL. */
  key: PayrollSeriesKey;
  /** i18n key under payroll.charts.series. */
  i18nKey: "approved" | "draft";
  color: ChartColor;
  pattern: ChartPattern;
  /** The amount (VND) of a period or of a branch's part of it. */
  value: (c: Pick<PeriodSummary | BranchPay, "approvedVnd" | "draftVnd">) => number;
  provisional: boolean;
};

export const PAYROLL_SERIES: readonly PayrollSeries[] = [
  { key: "approved", i18nKey: "approved", color: "chart-1", pattern: "solid", value: (c) => c.approvedVnd, provisional: false },
  { key: "draft", i18nKey: "draft", color: "chart-neutral", pattern: "diagonal", value: (c) => c.draftVnd, provisional: true },
];

const KEYS: readonly PayrollSeriesKey[] = PAYROLL_SERIES.map((s) => s.key);

/** `hide=` against the registry: unknown values dropped, and the last visible series is never hidden. */
export function parseHidden(raw: string | string[] | undefined): PayrollSeriesKey[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  const hidden = KEYS.filter((k) => wanted.has(k));
  return hidden.length < KEYS.length ? hidden : [];
}

export const visibleSeries = (hidden: readonly PayrollSeriesKey[]): PayrollSeries[] => PAYROLL_SERIES.filter((s) => !hidden.includes(s.key));

/** Next `hide` list when the legend item `key` is followed; null when that would hide the last visible series. */
export function toggleHidden(hidden: readonly PayrollSeriesKey[], key: PayrollSeriesKey): PayrollSeriesKey[] | null {
  if (hidden.includes(key)) return hidden.filter((k) => k !== key);
  if (KEYS.every((k) => k === key || hidden.includes(k))) return null;
  return [...hidden, key];
}
