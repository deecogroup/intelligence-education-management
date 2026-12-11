import { cn } from "@/lib/utils";
import { COLOR_CLASS, OUTLINE_CLASS, PATTERN_CLASS, type ChartColor, type ChartPattern } from "./chart-style";

/** 1.25 rem square showing a series' colour and pattern (legend, summary cards). Decorative. */
export function SeriesSwatch({ color, pattern, outline = false }: { color: ChartColor; pattern: ChartPattern; outline?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-5 shrink-0 rounded-sm border", OUTLINE_CLASS[color], outline ? "bg-transparent" : [COLOR_CLASS[color], PATTERN_CLASS[pattern]])}
    />
  );
}

/** Legend swatch of the "unfinished" marker (GroupedBars' provisional bar): a dashed outline, no series colour. Decorative. */
export function ProvisionalSwatch() {
  return <span aria-hidden className="inline-block size-5 shrink-0 rounded-sm border-2 border-dashed border-foreground bg-transparent" />;
}
