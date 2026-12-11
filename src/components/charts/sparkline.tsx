import { cn } from "@/lib/utils";

// Server-rendered inline SVG sparkline (docs/design/report-dashboards.md): the last N values of one figure,
// drawn with a line, a soft area and a dot on the latest value. Decorative: the figure beside it carries the
// number, and `ariaLabel` is a one-sentence summary ("6 tháng gần nhất: từ 1,8 triệu lên 1,3 triệu") written by the
// caller. Zero client JavaScript. Not a link and not the only place the numbers live.
export const SPARK_W = 96;
export const SPARK_H = 28;
const PAD = 3;

/** Points of the line in the SVG's own coordinates; one value gives one point in the middle; a flat series is drawn at mid height. */
export function sparkPoints(values: readonly number[], width = SPARK_W, height = SPARK_H, pad = PAD): { x: number; y: number }[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  return values.map((v, i) => ({
    x: Math.round((values.length === 1 ? width / 2 : pad + (i * innerW) / (values.length - 1)) * 10) / 10,
    y: Math.round((span === 0 ? height / 2 : pad + (1 - (v - min) / span) * innerH) * 10) / 10,
  }));
}

/** Without `ariaLabel` (or with an empty one) the sparkline is purely decorative and hidden from assistive technology, never an unnamed image. */
export function Sparkline({ values, ariaLabel, className, testId }: { values: readonly number[]; ariaLabel?: string; className?: string; testId?: string }) {
  const pts = sparkPoints(values);
  if (pts.length === 0) return null;
  const line = pts.map((p) => `${p.x},${p.y}`).join(" ");
  const last = pts[pts.length - 1];
  const area = pts.length > 1 ? `${pts[0].x},${SPARK_H} ${line} ${last.x},${SPARK_H}` : null;
  return (
    <svg
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel || undefined}
      aria-hidden={ariaLabel ? undefined : true}
      viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
      width={SPARK_W}
      height={SPARK_H}
      className={cn("h-7 w-24 shrink-0 text-primary-text", className)}
      data-testid={testId}
    >
      {area ? <polygon points={area} fill="currentColor" opacity={0.12} /> : null}
      {pts.length > 1 ? <polyline points={line} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" /> : null}
      <circle cx={last.x} cy={last.y} r={2.5} fill="currentColor" />
    </svg>
  );
}
