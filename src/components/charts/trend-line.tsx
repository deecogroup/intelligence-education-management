import Link from "next/link";
import type { CSSProperties } from "react";
import { cn } from "@/lib/utils";
import { COLOR_CLASS, type ChartColor } from "./chart-style";
import { columnCentre, signedAxis, topPercent } from "./scale";

// Server-rendered line (and optional area) trend chart for dashboards (docs/design/report-dashboards.md section 4;
// needs the amendment to ADR 0014 that allows line charts). One unit per chart, at most three series, light
// gridlines, round axis ticks starting at zero (a negative value adds round ticks below zero, a visible zero line and an area down to that line), the current month highlighted by a band and a word.
// No chart library and no client JavaScript: lines are an SVG stretched over the plot (non-scaling strokes), markers
// and axis labels are HTML, so text never distorts. Series are told apart by colour AND by line style AND by marker
// shape (greyscale-safe). Drill-down: each month label under the plot is one real link (touch target 2.75rem on a phone)
// whose accessible name lists every value of that month; per-series drill-down stays on the KPI tiles and in the folded table.
export type LineStyle = "solid" | "dashed" | "dotted";
export type MarkerShape = "circle" | "square" | "diamond";
export type TrendLineSeries = { key: string; label: string; color: ChartColor; line: LineStyle; marker: MarkerShape; /** Draw a soft area under the line (first series only). */ area?: boolean };
export type TrendLinePoint = { seriesKey: string; value: number; /** Printed on the highlighted month (short money). */ valueText: string; provisional?: boolean };
export type TrendLineGroup = {
  key: string;
  /** Printed under the plot ("T12", "12/26"). */
  shortLabel: string;
  /** Word printed under the label of the highlighted month ("Tháng này chưa kết thúc"). */
  note?: string;
  /** The month to highlight (the current one). */
  current?: boolean;
  /** null: not a link. */
  href: string | null;
  /** Full month, every value with its full amount: "Tháng 12/2026: Thu 12.500.000 ₫; Hoàn 0 ₫". */
  ariaLabel: string;
  testId: string;
  points: TrendLinePoint[];
};

const DASH: Record<LineStyle, string | undefined> = { solid: undefined, dashed: "6 4", dotted: "1 4" };
const STROKE_CLASS: Record<ChartColor, string> = {
  "chart-1": "stroke-chart-1",
  "chart-2": "stroke-chart-2",
  "chart-3": "stroke-chart-3",
  "chart-4": "stroke-chart-4",
  "chart-5": "stroke-chart-5",
  "chart-neutral": "stroke-chart-neutral",
};
const FILL_CLASS: Record<ChartColor, string> = {
  "chart-1": "fill-chart-1",
  "chart-2": "fill-chart-2",
  "chart-3": "fill-chart-3",
  "chart-4": "fill-chart-4",
  "chart-5": "fill-chart-5",
  "chart-neutral": "fill-chart-neutral",
};
const MARKER_CLASS: Record<MarkerShape, string> = { circle: "rounded-full", square: "rounded-[2px]", diamond: "rotate-45 rounded-[1px]" };
const TICKS = 5;
export const MAX_TREND_SERIES = 3;

/** Path points of one series in the 0..100 plot space: x centred on its month's column, y measured from the top. */
export function linePoints(values: readonly number[], max: number, min = 0): { x: number; y: number }[] {
  return values.map((v, i) => ({ x: columnCentre(i, values.length), y: topPercent(v, max, min) }));
}

/**
 * Runs of consecutive months that have a point for the series. A month without a point (no target set that month, a
 * series that did not exist yet) breaks the line instead of drawing it through zero (reports.md section 2: no target
 * cell, not a zero). Each run keeps its points in the 0..100 plot space.
 */
export function lineSegments(values: readonly (number | null)[], max: number, min = 0): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let run: { x: number; y: number }[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length > 0) out.push(run);
      run = [];
      return;
    }
    run.push({ x: columnCentre(i, values.length), y: topPercent(v, max, min) });
  });
  if (run.length > 0) out.push(run);
  return out;
}

/** Round axis ticks from the top (max) to zero: `[max, 4/5, 3/5, 2/5, 1/5, 0]`. */
export function axisTicks(max: number): number[] {
  return Array.from({ length: TICKS + 1 }, (_, i) => (max * (TICKS - i)) / TICKS);
}

/** Smallest vertical distance between two printed values of the highlighted month, in percent of the plot height
 * (about 19 px on a phone, 26 px on a desktop: one 16 px label plus a little air). */
export const VALUE_GAP = 10;

/** Highest position (percent from the top of the plot) a printed value may take: the label sits above its anchor, so
 * anything higher would be drawn over the legend. */
export const VALUE_MIN_TOP = 12;

/**
 * Where the values of the highlighted month are printed. A value normally sits just above its marker; when series are
 * close, the labels would sit on top of each other, so they are stacked: the lowest marker keeps its place and each
 * next one is moved up until it clears the one below by `gap`. The order (top to bottom) always follows the values.
 * Returns the top position (percent from the top of the plot) per key.
 */
export function stackValueTops(items: readonly { key: string; top: number }[], gap = VALUE_GAP, minTop = VALUE_MIN_TOP): Map<string, number> {
  let limit = Infinity;
  const up = [...items].sort((a, b) => b.top - a.top).map((it) => {
    const top = Math.min(it.top, limit - gap);
    limit = top;
    return { key: it.key, top };
  });
  // Clamp: if the stack was pushed above the plot, shift it back down from the top edge, keeping the order and the gap.
  const out = new Map<string, number>();
  let floor = minTop;
  [...up].reverse().forEach((it) => {
    const top = Math.max(it.top, floor);
    out.set(it.key, top);
    floor = top + gap;
  });
  return out;
}

/** "T12" on a phone with many months loses its "T" so 12 labels stay apart at 11 px; the full month is in the link's accessible name. */
function MonthLabel({ text }: { text: string }) {
  const m = /^T(\d+)$/.exec(text);
  if (!m) return <>{text}</>;
  return (
    <>
      <span className="max-sm:hidden">T</span>
      {m[1]}
    </>
  );
}

export function LegendLine({ s }: { s: TrendLineSeries }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-foreground">
      <svg aria-hidden width="26" height="12" viewBox="0 0 26 12" className="shrink-0">
        <line x1="1" y1="6" x2="25" y2="6" strokeWidth="2.25" strokeLinecap="round" strokeDasharray={DASH[s.line]} className={STROKE_CLASS[s.color]} />
      </svg>
      <span aria-hidden className={cn("inline-block size-2.5", COLOR_CLASS[s.color], MARKER_CLASS[s.marker])} />
      {s.label}
    </span>
  );
}

export function TrendLine({
  series,
  groups,
  axisText,
  caption,
  testId,
}: {
  series: TrendLineSeries[];
  groups: TrendLineGroup[];
  /** Compact money or count for an axis tick, from the same integer as the data. */
  axisText: (value: number) => string;
  caption: string;
  testId: string;
}) {
  const shown = series.slice(0, MAX_TREND_SERIES);
  const valueOf = (g: TrendLineGroup, key: string) => g.points.find((p) => p.seriesKey === key)?.value ?? null;
  const axis = signedAxis(groups.flatMap((g) => g.points.filter((p) => shown.some((s) => s.key === p.seriesKey)).map((p) => p.value)));
  const max = axis.hi;
  const min = axis.lo;
  const below = min < 0;
  // Ticks from the top down with their position from the top of the plot. Without a negative value this is exactly the classic axis.
  const ticks = below ? [...axis.ticks].reverse() : axisTicks(max);
  const tickTop = (t: number, i: number) => (below ? topPercent(t, max, min) : (i * 100) / TICKS);
  const zeroTop = topPercent(0, max, min);
  const n = groups.length;
  return (
    <figure className="min-w-0" data-testid={testId}>
      <figcaption className="sr-only">{caption}</figcaption>
      <ul className="mb-3 flex flex-wrap gap-x-4 gap-y-1" data-testid={`${testId}-legend`}>
        {shown.map((s) => (
          <li key={s.key}>
            <LegendLine s={s} />
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-1 sm:gap-x-2">
        <div className="relative h-48 w-11 sm:w-14 lg:h-64 lg:w-16" aria-hidden>
          {ticks.map((t, i) => (
            <span key={i} className="absolute right-0 -translate-y-1/2 text-[11px] leading-none whitespace-nowrap text-muted-foreground tabular-nums" style={{ top: `${tickTop(t, i)}%` }}>
              {axisText(t)}
            </span>
          ))}
        </div>
        <div className="relative h-48 lg:h-64" data-testid={`${testId}-plot`}>
          {ticks.map((t, i) => (
            <span
              key={i}
              aria-hidden
              data-zero-line={below && t === 0 ? "true" : undefined}
              className={cn("absolute inset-x-0 border-t", below ? (t === 0 ? "border-foreground/60" : "border-border/60") : i === TICKS ? "border-border" : "border-border/60")}
              style={{ top: `${tickTop(t, i)}%` }}
            />
          ))}
          {groups.map((g, i) =>
            g.current ? <span key={g.key} aria-hidden data-testid={`${testId}-current`} className="absolute inset-y-0 rounded-md bg-primary-text/8" style={{ left: `${(i * 100) / n}%`, width: `${100 / n}%` }} /> : null,
          )}
          <svg aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
            {shown.map((s) => {
              const segments = lineSegments(groups.map((g) => valueOf(g, s.key)), max, min).filter((pts) => pts.length > 1);
              return (
                <g key={s.key}>
                  {segments.map((pts) => {
                    const line = pts.map((p) => `${p.x},${p.y}`).join(" ");
                    return (
                      <g key={`${pts[0].x}`}>
                        {s.area ? <polygon points={`${pts[0].x},${zeroTop} ${line} ${pts[pts.length - 1].x},${zeroTop}`} className={FILL_CLASS[s.color]} opacity={0.07} /> : null}
                        <polyline points={line} fill="none" strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={DASH[s.line]} vectorEffect="non-scaling-stroke" className={STROKE_CLASS[s.color]} data-series={s.key} />
                      </g>
                    );
                  })}
                </g>
              );
            })}
          </svg>
          {shown.map((s) =>
            groups.map((g, i) => {
              const p = g.points.find((x) => x.seriesKey === s.key);
              if (!p) return null;
              const style: CSSProperties = { left: `${columnCentre(i, n)}%`, top: `${topPercent(p.value, max, min)}%` };
              return (
                <span key={`${s.key}-${g.key}`} aria-hidden className="absolute -translate-x-1/2 -translate-y-1/2" style={style} data-testid={`${testId}-point-${s.key}-${g.key}`}>
                  <span className={cn("block size-2.5 border-2", MARKER_CLASS[s.marker], p.provisional ? "border-dashed border-foreground bg-card" : cn("border-card", COLOR_CLASS[s.color]))} />
                </span>
              );
            }),
          )}
          {groups.flatMap((g) => (g.current ? [g] : [])).map((g) => {
            const i = groups.indexOf(g);
            const tops = stackValueTops(shown.flatMap((o) => { const q = g.points.find((x) => x.seriesKey === o.key); return q ? [{ key: o.key, top: topPercent(q.value, max, min) }] : []; }));
            return shown.map((s) => {
              const p = g.points.find((x) => x.seriesKey === s.key);
              if (!p) return null;
              // The value is printed over the highlighted month. At the first and last column it is anchored to the
              // plot edge instead of centred, so it never sticks out of the chart whatever the font's text width.
              const edge = i === 0 ? "start" : i === n - 1 ? "end" : "centre";
              const left = edge === "start" ? (i * 100) / n : edge === "end" ? ((i + 1) * 100) / n : columnCentre(i, n);
              const shift = edge === "start" ? "0%" : edge === "end" ? "-100%" : "-50%";
              const style: CSSProperties = { left: `${left}%`, top: `${tops.get(s.key) ?? topPercent(p.value, max, min)}%`, transform: `translate(${shift}, calc(-100% - 0.5rem))`, maxWidth: "100%" };
              return (
                <span key={`${s.key}-${g.key}-value`} aria-hidden className="absolute rounded-sm bg-card/90 px-1 text-xs font-semibold whitespace-nowrap tabular-nums" style={style} data-testid={`${testId}-value-${s.key}-${g.key}`}>
                  {p.valueText}
                </span>
              );
            });
          })}
        </div>
        <span />
        <ol className="flex" data-testid={`${testId}-months`}>
          {groups.map((g) => {
            const inner = (
              <>
                <span className={cn("text-[11px] tracking-tighter tabular-nums sm:text-xs sm:tracking-normal", g.current ? "font-semibold text-foreground" : "text-muted-foreground")}>{n > 8 ? <MonthLabel text={g.shortLabel} /> : g.shortLabel}</span>
                {g.note ? <span className="sr-only">{g.note}</span> : null}
              </>
            );
            const cls = "flex min-h-touch min-w-0 flex-1 flex-col items-center justify-center rounded-md lg:min-h-8";
            return (
              <li key={g.key} className="flex min-w-0 flex-1" data-current={g.current ? "true" : undefined}>
                {g.href ? (
                  <Link href={g.href} aria-label={g.ariaLabel} title={g.ariaLabel} data-testid={g.testId} className={cn(cls, "hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none")}>
                    {inner}
                  </Link>
                ) : (
                  <span role="img" aria-label={g.ariaLabel} title={g.ariaLabel} data-testid={g.testId} className={cls}>
                    {inner}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      </div>
      {groups.some((g) => g.current && g.note) ? (
        <p className="mt-1 text-xs text-muted-foreground" data-testid={`${testId}-note`}>
          {groups.find((g) => g.current && g.note)?.note}
        </p>
      ) : null}
    </figure>
  );
}
