// Series registry of Settings → Usage (issue #182, docs/specs/reports.md sections 9 and 11.7): one
// series per branch. Colours alone do not tell series apart (the tokens are close in greyscale), so
// each branch also gets its own pattern; the chart shows the branch code as the direct label and the
// full figures stay in the accessible names and the folded table. Counts, not money.
import type { ChartColor, ChartPattern } from "@/components/charts/chart-style";

export type UsageSeries = { key: string; branchId: string; code: string; name: string; color: ChartColor; pattern: ChartPattern };

const COLORS: readonly ChartColor[] = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5"];
const PATTERNS: readonly ChartPattern[] = ["solid", "diagonal", "dots", "horizontal", "vertical", "cross"];

/** One series per branch, in the order given. Colour and pattern advance together (5 colours, 6 patterns), so no two of the first 30 branches look alike. */
export function usageSeries(branches: readonly { id: string; code: string; name: string }[]): UsageSeries[] {
  return branches.map((b, i) => ({ key: b.id, branchId: b.id, code: b.code, name: b.name, color: COLORS[i % COLORS.length]!, pattern: PATTERNS[i % PATTERNS.length]! }));
}
