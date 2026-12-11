import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FilterBar, filterHref, periodPresets } from "./filter-bar";

const labels = { 1: "Tháng này", 3: "3 tháng", 6: "6 tháng", 12: "12 tháng" } as const;

describe("filterHref", () => {
  it("drops empty values and keeps the others in order", () => {
    expect(filterHref("/r", { branch: "b1", months: 3, hide: "", x: null, y: undefined })).toBe("/r?branch=b1&months=3");
    expect(filterHref("/r", {})).toBe("/r");
  });
});

describe("periodPresets", () => {
  it("builds one link per preset, keeps the other parameters and marks the active one", () => {
    const p = periodPresets("/r", { branch: "b1" }, 6, labels);
    expect(p.map((x) => x.key)).toEqual(["1", "3", "6", "12"]);
    expect(p[1].href).toBe("/r?branch=b1&months=3");
    expect(p.filter((x) => x.active).map((x) => x.key)).toEqual(["6"]);
  });
});

describe("FilterBar", () => {
  const presets = periodPresets("/r", {}, 3, labels);
  const props = { action: "/r", label: "Bộ lọc báo cáo", presets, presetsLabel: "Khoảng thời gian", applyLabel: "Áp dụng", testId: "f" };
  it("renders presets as plain links with aria-current on the active one", () => {
    const out = renderToStaticMarkup(<FilterBar {...props} />);
    expect(out).toContain('role="search"');
    expect(out).toContain('href="/r?months=12"');
    expect(out.match(/aria-current="true"/g)).toHaveLength(1);
    expect(out).not.toContain("<form");
  });
  it("adds a GET form with a labelled branch select and carries hidden parameters", () => {
    const out = renderToStaticMarkup(
      <FilterBar {...props} hidden={{ months: 3, hide: "refund", skip: "" }} branch={{ label: "Chi nhánh", allLabel: "Tất cả chi nhánh", value: "b2", options: [{ id: "b1", name: "A" }, { id: "b2", name: "B" }] }} actions={<button>Xuất Excel</button>} />,
    );
    expect(out).toContain('method="get"');
    expect(out).toContain('name="months" value="3"');
    expect(out).toContain('name="hide" value="refund"');
    expect(out).not.toContain('name="skip"');
    expect(out).toContain('for="f-branch"');
    expect(out).toContain("Tất cả chi nhánh");
    expect(out).toContain("Xuất Excel");
  });
  it("a month-end report has a labelled month select in the form and no presets", () => {
    const out = renderToStaticMarkup(
      <FilterBar action="/r" label="Bộ lọc báo cáo" applyLabel="Áp dụng" testId="f" month={{ label: "Tháng", name: "month", value: "2026-11", options: [{ value: "2026-12", label: "Tháng 12/2026" }, { value: "2026-11", label: "Tháng 11/2026" }] }} />,
    );
    expect(out).toContain('for="f-month"');
    expect(out).toContain('name="month"');
    expect(out).toMatch(/<option value="2026-11" selected/);
    expect(out).not.toContain("<nav");
    expect(out).not.toContain(`id="f-branch"`);
  });
  it("a month select replaces the presets: no preset links, one GET form with the select, the branch select and the apply button", () => {
    const out = renderToStaticMarkup(
      <FilterBar
        {...props}
        presets={[]}
        hidden={{ hide: "earned" }}
        period={{ label: "Tháng", name: "month", value: "2026-11", options: [{ value: "2026-12", label: "Tháng 12/2026" }, { value: "2026-11", label: "Tháng 11/2026" }] }}
      />,
    );
    expect(out).not.toContain("<nav");
    expect(out).toContain('name="month"');
    expect(out).toContain('for="f-period"');
    expect(out).toContain('<option value="2026-11" selected');
    expect(out).toContain('name="hide" value="earned"');
    expect(out).toContain("Áp dụng");
    expect(out).not.toContain('name="branch"');
  });
});
