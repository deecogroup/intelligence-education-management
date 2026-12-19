import { cn } from "@/lib/utils";
import { PATTERN_CLASS } from "./chart-style";

// Progress against a target (docs/specs/reports.md section 2: shared by the sales dashboard's target tile and the owner
// overview's sales against target). A span, so it can sit inside a tile's note; a `progressbar` with the figure in its
// accessible name (the caller passes the full amounts in `label`). The percent is also always printed by the caller,
// so the bar is never the only cue. `percent` null draws an empty track without a value (no target). A provisional figure
// (an unfinished month) gets the light hatch and a dashed outline besides the word the caller prints.
// Server component, no client JavaScript.
export function ProgressBar({ percent, label, provisional = false, size = "sm", testId }: { percent: number | null; label: string; provisional?: boolean; size?: "sm" | "md"; testId?: string }) {
  const width = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.min(100, Math.max(0, percent))}
      className={cn("block w-full min-w-24 overflow-hidden rounded-full bg-muted", size === "md" ? "h-3" : "h-2")}
      data-testid={testId}
    >
      <span className={cn("block h-full rounded-full bg-primary", provisional && cn(PATTERN_CLASS.light, "outline-1 -outline-offset-1 outline-dashed outline-foreground"))} style={{ width: `${width}%` }} />
    </span>
  );
}
