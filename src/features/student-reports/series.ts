// Reports > Students (issue #300, ADR 0014 amendment 1): the series registry. One entry per measure;
// summary cards, the combined charts, the legend and the tables all iterate it, so a new measure is
// one more entry here plus its figures field and glossary strings.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";
import type { StudentReportKind } from "@/db/schema";
import type { FigureKind, StudentReportFigures } from "./model";

export type StudentReportSeries = {
  /** Also the i18n key (kinds.*, totals.*, charts.seriesShort.*) and the URL `hide=` value. */
  kind: FigureKind;
  /** `kind` passed to studentReportListQuery for drill-down. */
  listKind: StudentReportKind;
  color: ChartColor;
  pattern: ChartPattern;
  value: (f: StudentReportFigures) => number;
};

export const STUDENT_REPORT_SERIES: readonly StudentReportSeries[] = [
  { kind: "new", listKind: "new", color: "chart-1", pattern: "solid", value: (f) => f.newCount },
  { kind: "renewal", listKind: "renewal", color: "chart-2", pattern: "diagonal", value: (f) => f.renewalCount },
  { kind: "returning", listKind: "returning", color: "chart-3", pattern: "dots", value: (f) => f.returningCount },
  { kind: "left", listKind: "left", color: "chart-neutral", pattern: "horizontal", value: (f) => f.leftCount },
];

const KNOWN = STUDENT_REPORT_SERIES.map((s) => s.kind);

/** Parse `hide` (comma list) against the registry; unknown values and duplicates dropped; never hides all. */
export function parseHiddenSeries(raw: string | string[] | undefined): FigureKind[] {
  const text = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  const wanted = new Set(text.split(",").map((s) => s.trim()));
  const hidden = KNOWN.filter((k) => wanted.has(k));
  return hidden.length >= KNOWN.length ? [] : hidden;
}

/** Visible series in registry order. */
export function visibleSeries(hidden: readonly FigureKind[]): readonly StudentReportSeries[] {
  return STUDENT_REPORT_SERIES.filter((s) => !hidden.includes(s.kind));
}

/** Next `hide` list when the legend item for `kind` is followed (toggle); null if that would hide the last visible one. */
export function toggleHidden(hidden: readonly FigureKind[], kind: FigureKind): FigureKind[] | null {
  if (hidden.includes(kind)) return KNOWN.filter((k) => k !== kind && hidden.includes(k));
  const next = KNOWN.filter((k) => k === kind || hidden.includes(k));
  return next.length >= KNOWN.length ? null : next;
}
