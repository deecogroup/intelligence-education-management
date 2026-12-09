import { cn } from "@/lib/utils";
import { COLOR_CLASS, OUTLINE_CLASS, PATTERN_CLASS, type ChartColor, type ChartPattern } from "./chart-style";

/** 1 rem square showing a series' colour and pattern (legend, summary cards). Decorative. */
export function SeriesSwatch({ color, pattern, outline = false }: { color: ChartColor; pattern: ChartPattern; outline?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn("inline-block size-4 shrink-0 rounded-sm border-2", OUTLINE_CLASS[color], outline ? "bg-transparent" : [COLOR_CLASS[color], PATTERN_CLASS[pattern]])}
    />
  );
}
