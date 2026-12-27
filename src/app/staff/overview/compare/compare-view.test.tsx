import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import vi from "../../../../../messages/vi.json";
import { COMPARE_FIGURES } from "@/features/owner-overview/compare-figures";
import { GROUP_FIGURES } from "@/features/owner-overview/compare-group-figures";
import type { CompareDrills, CompareExtremes, CompareRow } from "@/features/owner-overview/compare-model";
import { CompareView, type CompareViewState } from "./compare-view";

// Issue #160: the ranked bars and the folded table are rendered from a hand-made comparison (the seed has no way to
// empty a tenant). Checks the words that carry best and worst, the links, the sort headers and the empty state.
const A = "a0000000-0000-4000-8000-00000000000a";
const B = "b0000000-0000-4000-8000-00000000000b";
const C = "c0000000-0000-4000-8000-00000000000c";
const figures = COMPARE_FIGURES.filter((f) => ["earnedVnd", "left", "renewalRate"].includes(f.key));
const row = (id: string, name: string, earnedVnd: number, left: number, renewalRate: number | null): CompareRow => ({ id, name, values: { earnedVnd, left, renewalRate } });
const rows = [row(A, "Chi nhánh A", 2_500_000, 3, 40), row(B, "Chi nhánh B", 9_000_000, 1, null), row(C, "Chi nhánh C", 0, 3, 80)];
const extremes: CompareExtremes = { earnedVnd: { best: [B], worst: [C] }, left: { best: [B], worst: [A, C] }, renewalRate: { best: [C], worst: [A] } };
const drills: CompareDrills = Object.fromEntries(rows.map((r) => [r.id, { earnedVnd: r.values.earnedVnd ? `/staff/reports/earned-outstanding?branch=${r.id}` : null, left: null, renewalRate: null }]));
const state: CompareViewState = { by: "branch", defaultBy: "branch", branchId: null, month: "2026-11", figure: "earnedVnd", sort: "earnedVnd", dir: "desc" };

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

  it("ranks the bars best first with the words Tốt nhất and Kém nhất and the compact amount", () => {
    const html = render();
    const order = [B, A, C].map((id) => html.indexOf(`data-testid="compare-bar-${id}"`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(html).toContain("9 triệu · Tốt nhất");
    expect(html).toContain("0 · Kém nhất");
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
    expect(html).toContain("Chi nhánh B: 1, Tốt nhất");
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
    expect(html).not.toContain("· Tốt nhất");
    expect(html).not.toContain("· Kém nhất");
    expect(html).not.toContain('data-mark="best"');
    expect(html).not.toContain('data-mark="worst"');
  });
});

// Course and level views (#505): the same bars and table with the four figures, the words of the view, the notes under the table.
describe("CompareView by course and level", () => {
  const K1 = "c1000000-0000-4000-8000-0000000000c1";
  const K2 = "c2000000-0000-4000-8000-0000000000c2";
  const NONE = "__none__";
  const gRows: CompareRow[] = [
    { id: K1, name: "Khóa Mẫu 1", values: { earnedVnd: 3_000_000, active: 8, new: 2, left: 1 } },
    { id: K2, name: "Khóa Mẫu 2", values: { earnedVnd: 1_000_000, active: 3, new: 0, left: 0 } },
    { id: NONE, name: "Chưa đặt trình độ", values: { earnedVnd: 10, active: 1, new: 0, left: 0 } },
  ];
  const gExtremes: CompareExtremes = { earnedVnd: { best: [K1], worst: [K2] }, active: { best: [K1], worst: [K2] }, new: { best: [K1], worst: [K2] }, left: { best: [K2], worst: [K1] } };
  const gDrills: CompareDrills = { [K1]: { earnedVnd: "/staff/reports/earned-outstanding?month=2026-11", active: `/staff/reports/students/list?kind=active&month=2026-11&course=${K1}`, new: null, left: null }, [K2]: {}, [NONE]: {} };
  const renderG = (by: "course" | "level", o: { rows?: CompareRow[]; left?: number; figure?: string } = {}) =>
    renderToStaticMarkup(
      <NextIntlClientProvider locale="vi" messages={vi}>
        <CompareView rows={o.rows ?? gRows} extremes={gExtremes} drills={gDrills} figures={GROUP_FIGURES as never} leftWithoutCourse={o.left} view={{ ...state, by, figure: o.figure ?? "earnedVnd", sort: o.figure ?? "earnedVnd" }} currentMonth="2026-12" exportHref="/api/overview/compare/export?by=course" />
      </NextIntlClientProvider>,
    );

  it("lists only the four figures as columns, no branch-only figure", () => {
    const html = renderG("course");
    for (const k of ["earnedVnd", "active", "new", "left"]) expect(html).toContain(`data-testid="compare-sort-${k}"`);
    expect(html).not.toContain("compare-sort-renewalRate");
    expect(html).not.toContain("compare-sort-fillRate");
  });
  it("uses the words of the view and carries the by in the sort links", () => {
    const html = renderG("level");
    expect(html).toContain("Xếp hạng trình độ: Doanh thu đã ghi nhận");
    expect(html).toContain("So sánh trình độ, tháng 11/2026");
    expect(html).toMatch(/href="\/staff\/overview\/compare\?by=level&amp;month=2026-11&amp;figure=earnedVnd&amp;sort=left&amp;dir=asc"/);
    expect(renderG("course")).toContain("Xếp hạng khóa học: Doanh thu đã ghi nhận");
  });
  it("marks in words, never marks the row without a level, and links bars to their lists", () => {
    const html = renderG("course");
    expect(html).toContain(`data-testid="compare-cell-${K1}-earnedVnd" data-value="3000000" data-mark="best"`);
    expect(html).toContain(`data-testid="compare-cell-${NONE}-earnedVnd" data-value="10" data-mark=""`);
    expect(html).toMatch(new RegExp(`<a [^>]*data-testid="compare-bar-${K1}"[^>]*href="/staff/reports/earned-outstanding`));
  });
  it("says that studying and left may not add up, and counts leavers without a course", () => {
    const html = renderG("course", { left: 3 });
    expect(html).toContain("có thể không cộng lại bằng số của chi nhánh");
    expect(html).toContain("3 học viên ngừng học chưa tìm được khóa học");
    expect(renderG("course")).not.toContain("compare-left-without-course");
    expect(renderG("level")).toContain("Chưa đặt trình độ");
    expect(renderG("course")).not.toContain("Sửa trình độ của khóa học");
    expect(renderG("level")).toContain("Sửa trình độ của khóa học");
  });
  it("has its own empty state", () => {
    expect(renderG("course", { rows: [] })).toContain("Chưa có khóa học nào có số liệu trong tháng này");
    expect(renderG("level", { rows: [] })).toContain("Chưa có trình độ nào có số liệu trong tháng này");
  });

  describe("course view with many rows", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ id: `k${i}`, name: `Khóa ${i}`, values: { earned: 1000 * (i + 1), active: i, new: 0, left: 0 } }) as unknown as CompareRow);
    const gfigures = [...GROUP_FIGURES] as unknown as typeof figures;
    const html = (rs: CompareRow[]) =>
      renderToStaticMarkup(
        <NextIntlClientProvider locale="vi" messages={vi}>
          <CompareView rows={rs} extremes={{}} drills={{}} figures={gfigures} view={{ ...state, by: "course", figure: gfigures[0].key, sort: gfigures[0].key }} currentMonth="2026-12" exportHref={null} />
        </NextIntlClientProvider>,
      );
    it("shows 6 bars, then Xem tất cả to the table, which keeps every row", () => {
      const out = html(many);
      expect(out.match(/data-testid="compare-bar-/g)).toHaveLength(6);
      expect(out).toContain('data-testid="compare-view-all"');
      expect(out).toContain("Xem tất cả");
      expect(out.match(/data-testid="compare-row-/g)).toHaveLength(9);
    });
    it("shows no Xem tất cả with 6 rows or fewer", () => {
      const out = html(many.slice(0, 6));
      expect(out.match(/data-testid="compare-bar-/g)).toHaveLength(6);
      expect(out).not.toContain("compare-view-all");
    });
    it("level view: the subtitle does not promise the best first", () => {
      const out = renderToStaticMarkup(
        <NextIntlClientProvider locale="vi" messages={vi}>
          <CompareView rows={many.slice(0, 2)} extremes={{}} drills={{}} figures={gfigures} view={{ ...state, by: "level", figure: gfigures[0].key, sort: gfigures[0].key }} currentMonth="2026-12" exportHref={null} />
        </NextIntlClientProvider>,
      );
      expect(out).not.toContain("tốt nhất ở đầu danh sách");
    });
  });
});
