// Figure-card helpers shared by chart-first screens (docs/specs/reports.md sections 1 and 4): the change
// against the previous period and the compact money form. Pure; no money is formatted here (the screen
// turns `compactVnd` into words with its own strings, and always keeps the full amount in the accessible name).
export type PeriodChange = { current: number; previous: number; change: number; percent: number | null };

/** Current against previous; the percentage is null when the previous figure is 0 (never a percentage of zero). */
export function periodChange(current: number, previous: number): PeriodChange {
  return { current, previous, change: current - previous, percent: previous === 0 ? null : Math.round(((current - previous) * 100) / Math.abs(previous)) };
}

export type ChangeText = { kind: "up" | "down" | "none" | "previousZero"; change: number; percent: number };

/** What the card says: none (equal), previousZero ("Kỳ trước: 0", no percentage) or up/down with absolute values. */
export function changeText(c: PeriodChange): ChangeText {
  if (c.previous === 0) return { kind: "previousZero", change: Math.abs(c.change), percent: 0 };
  if (c.change === 0) return { kind: "none", change: 0, percent: 0 };
  return { kind: c.change > 0 ? "up" : "down", change: Math.abs(c.change), percent: Math.abs(c.percent ?? 0) };
}

export type CompactUnit = "billion" | "million" | "thousand" | "unit";

/** Short form for a bar label: 1.250.000 -> { unit: "million", value: 1.3 }. The full amount stays in the accessible name. */
export function compactVnd(amount: number): { unit: CompactUnit; value: number } {
  const abs = Math.abs(amount);
  const [unit, div]: [CompactUnit, number] = abs >= 1e9 ? ["billion", 1e9] : abs >= 1e6 ? ["million", 1e6] : abs >= 1e3 ? ["thousand", 1e3] : ["unit", 1];
  return { unit, value: Math.round((amount / div) * 10) / 10 };
}
