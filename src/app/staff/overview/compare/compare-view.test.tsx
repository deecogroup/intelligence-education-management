import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { COMPARE_FIGURES } from "@/features/owner-overview/compare-figures";
import type { CompareDrills, CompareExtremes, CompareRow } from "@/features/owner-overview/compare-model";
import { CompareView, type CompareViewState } from "./compare-view";

// Issue #160: the ranked bars and the folded table are rendered from a hand-made comparison (the seed has no way to
// empty a tenant). Checks the words that carry best and worst, the links, the sort headers and the empty state.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const C = "c0000000-0000-4000-8000-00000000000c";
const figures = COMPARE_FIGURES.filter((f) => ["earnedVnd", "left", "renewalRate"].includes(f.key));
const row = (id: string, name: string, earnedVnd: number, left: number, renewalRate: number | null): CompareRow => ({ branchId: id, name, values: { earnedVnd, left, renewalRate } });
const rows = [row(A, "Chi nhánh A", 2_500_000, 3, 40), row(B, "Chi nhánh B", 9_000_000, 1, null), row(C, "Chi nhánh C", 0, 3, 80)];
const extremes: CompareExtremes = { earnedVnd: { best: [B], worst: [C] }, left: { best: [B], worst: [A, C] }, renewalRate: { best: [C], worst: [A] } };
const drills: CompareDrills = Object.fromEntries(rows.map((r) => [r.branchId, { earnedVnd: r.values.earnedVnd ? `/staff/reports/earned-outstanding?branch=${r.branchId}` : null, left: null, renewalRate: null }]));
const state: CompareViewState = { branchId: null, month: "2026-11", figure: "earnedVnd", sort: "earnedVnd", dir: "desc" };

const render = (o: { rows?: CompareRow[]; view?: Partial<CompareViewState>; currentMonth?: string; exportHref?: string | null } = {}) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi}>
      <CompareView rows={o.rows ?? rows} extremes={o.rows ? {} : extremes} drills={drills} figures={figures} view={{ ...state, ...o.view }} currentMonth={o.currentMonth ?? "2026-12"} exportHref={o.exportHref === undefined ? "/api/overview/compare/export?month=2026-11" : o.exportHref} />
    </NextIntlClientProvider>,
  );

describe("CompareView", () => {
  it("shows the empty state without branches", () => {
    const html = render({ rows: [] });
    expect(html).toContain("Chưa có chi nhánh để so sánh");
    expect(html).not.toContain("compare-chart");
  });

  it("ranks the bars best first with the words Cao nhất and Thấp nhất and the compact amount", () => {
    const html = render();
    const order = [B, A, C].map((id) => html.indexOf(`data-testid="compare-bar-${id}"`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("9 triệu · Cao nhất");
    expect(html).toContain("0 · Thấp nhất");
    // The best bar is solid, the worst diagonal: a pattern as well as a word.
    expect(html).toContain("Chi nhánh B: 9.000.000");
  });

  it("links a bar to its list only when it has a drill-down", () => {
    const html = render();
    expect(html).toMatch(new RegExp(`<a [^>]*data-testid="compare-bar-${B}"[^>]*href="/staff/reports/earned-outstanding\\?branch=${B}"`));
    expect(html).not.toMatch(new RegExp(`<a [^>]*data-testid="compare-bar-${C}"`));
  });

  it("lists lower-is-better figures with the lowest first", () => {
    const html = render({ view: { figure: "left", sort: "left", dir: "asc" } });
    expect(html.indexOf(`compare-bar-${B}`)).toBeLessThan(html.indexOf(`compare-bar-${A}`));
    expect(html).toContain("Chi nhánh B: 1, Cao nhất");
  });

  it("table: sort headers are links with aria-sort, null shows a dash, marks are words", () => {
    const html = render({ view: { sort: "left", dir: "asc" } });
    expect(html).toContain('aria-sort="ascending"');
    expect(html).toContain('aria-sort="none"');
    expect(html).toMatch(/href="\/staff\/overview\/compare\?month=2026-11&amp;figure=earnedVnd&amp;sort=left&amp;dir=desc"/);
    expect(html).toContain(`data-testid="compare-cell-${B}-renewalRate" data-value="" data-mark=""`);
    expect(html).toContain(`data-testid="compare-cell-${B}-earnedVnd" data-value="9000000" data-mark="best"`);
    expect(html).toContain("9.000.000");
    expect(html).toContain("40,0%");
  });

  it("marks the current month as provisional and carries the export link", () => {
    expect(render({ currentMonth: "2026-11" })).toContain('data-testid="compare-provisional"');
    expect(render()).not.toContain('data-testid="compare-provisional"');
    expect(render()).toContain('href="/api/overview/compare/export?month=2026-11"');
    expect(render({ exportHref: null })).not.toContain("compare-export");
  });

  it("with one branch nothing is marked", () => {
    const html = render({ rows: [rows[0]] });
    expect(html).not.toContain("· Cao nhất");
    expect(html).not.toContain("· Thấp nhất");
    expect(html).not.toContain('data-mark="best"');
    expect(html).not.toContain('data-mark="worst"');
  });
});
