// Chart colours and patterns (ADR 0014 amendment 1). Static class maps so Tailwind sees every class;
// no inline colour strings. A pattern draws stripes or dots in the card colour over the series colour.
export type ChartColor = "chart-1" | "chart-2" | "chart-3" | "chart-4" | "chart-5" | "chart-neutral";
export type ChartPattern = "solid" | "diagonal" | "dots" | "horizontal" | "vertical" | "cross" | "light";

export const COLOR_CLASS: Record<ChartColor, string> = {
  "chart-1": "bg-chart-1",
  "chart-2": "bg-chart-2",
  "chart-3": "bg-chart-3",
  "chart-4": "bg-chart-4",
  "chart-5": "bg-chart-5",
  "chart-neutral": "bg-chart-neutral",
};

export const OUTLINE_CLASS: Record<ChartColor, string> = {
  "chart-1": "border-chart-1",
  "chart-2": "border-chart-2",
  "chart-3": "border-chart-3",
  "chart-4": "border-chart-4",
  "chart-5": "border-chart-5",
  "chart-neutral": "border-chart-neutral",
};

// Stripe period 4 px so the pattern shows on a 6 px bar. Dots are 3.2 px in diameter on a 7 px grid (issue #331),
// clearly coarser than the 1 px diagonal stripes, so the two differ at a glance in greyscale.
export const PATTERN_CLASS: Record<ChartPattern, string> = {
  solid: "",
  // Light hatch for provisional bars only (dashboards, docs/design/report-dashboards.md): thin card-coloured stripes every 8 px, so the bar stays mostly solid.
  light: "bg-[image:repeating-linear-gradient(135deg,var(--card)_0_1.5px,transparent_1.5px_8px)]",
  diagonal: "bg-[image:repeating-linear-gradient(45deg,var(--card)_0_1px,transparent_1px_4px)]",
  dots: "bg-[image:radial-gradient(circle,var(--card)_1.6px,transparent_2px)] bg-[length:7px_7px]",
  horizontal: "bg-[image:repeating-linear-gradient(0deg,var(--card)_0_1px,transparent_1px_4px)]",
  vertical: "bg-[image:repeating-linear-gradient(90deg,var(--card)_0_1px,transparent_1px_4px)]",
  cross:
    "bg-[image:repeating-linear-gradient(0deg,var(--card)_0_1px,transparent_1px_4px),repeating-linear-gradient(90deg,var(--card)_0_1px,transparent_1px_4px)]",
};
