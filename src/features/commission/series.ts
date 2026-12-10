// Commission overview trend (issue #325, docs/specs/reports.md section 6): the series registry. Approved, draft and
// not-yet-filed commission are separate series, never added into each other (defaults row 240); draft and
// not-yet-filed are told apart from approved by pattern and word. A salesperson has their own two series (their
// approved statements, and the running total of the unfinished month). Pure.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";

export type CommissionStage = "approved" | "draft" | "unfiled";
export type OwnSeriesKey = "ownApproved" | "ownRunning";
export type SeriesKey = CommissionStage | OwnSeriesKey;

export type CommissionSeries = {
  /** Also the `hide=` value in the URL (team series only). */
  key: SeriesKey;
  /** i18n key under commission.trend.series (`<key>.label`, `<key>.short`). */
  color: ChartColor;
  pattern: ChartPattern;
  /** Drafts and estimates carry a pattern, a dashed outline and the word. */
  provisional: boolean;
};

export const TEAM_SERIES: readonly CommissionSeries[] = [
  { key: "approved", color: "chart-1", pattern: "solid", provisional: false },
  { key: "draft", color: "chart-neutral", pattern: "diagonal", provisional: true },
  { key: "unfiled", color: "chart-neutral", pattern: "dots", provisional: true },
];

export const OWN_SERIES: readonly CommissionSeries[] = [
  { key: "ownApproved", color: "chart-1", pattern: "solid", provisional: false },
  { key: "ownRunning", color: "chart-neutral", pattern: "dots", provisional: true },
];

const KEYS: readonly CommissionStage[] = TEAM_SERIES.map((s) => s.key as CommissionStage);

/** `hide=` against the registry: unknown values dropped; a chart never loses its last series. */
export function parseHidden(raw: string | string[] | undefined): CommissionStage[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  const hidden = KEYS.filter((k) => wanted.has(k));
  return hidden.length < KEYS.length ? hidden : [];
}

/** The next `hide` list when the legend item `key` is followed; null when that would hide the last visible series. */
export function toggleHidden(hidden: readonly CommissionStage[], key: CommissionStage): CommissionStage[] | null {
  if (hidden.includes(key)) return hidden.filter((k) => k !== key);
  if (KEYS.every((k) => k === key || hidden.includes(k))) return null;
  return [...hidden, key];
}

export const visibleTeamSeries = (hidden: readonly CommissionStage[]): CommissionSeries[] => TEAM_SERIES.filter((s) => !hidden.includes(s.key as CommissionStage));
