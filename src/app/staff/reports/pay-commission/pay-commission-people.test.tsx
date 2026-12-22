import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildCommissionPeoplePanel, buildPayPeoplePanel, type CommissionPersonDbRow, type PayPersonDbRow } from "@/features/finance-reports/pay-commission-people-model";
import vi from "../../../../../messages/vi.json";
import { PeopleBarPanel, PeopleTable } from "./pay-commission-people";

const pay = (i: number, approved: number, draft = 0, unpriced = 0): PayPersonDbRow => ({
  personId: `t${i}`,
  name: `Giáo viên ${i} (Mẫu)`,
  month: "2026-12",
  approvedVnd: approved,
  approvedStatementCount: approved !== 0 ? 1 : 0,
  draftVnd: draft,
  draftStatementCount: draft !== 0 ? 1 : 0,
  unpricedLineCount: unpriced,
});
const com = (i: number, approved: number, unfiled = 0): CommissionPersonDbRow => ({
  personId: `s${i}`,
  name: `Tư vấn viên ${i} (Mẫu)`,
  month: "2026-12",
  approvedVnd: approved,
  approvedStatementCount: 1,
  draftVnd: 0,
  draftStatementCount: 0,
  unfiledVnd: unfiled,
  unfiledLineCount: unfiled > 0 ? 1 : 0,
});
const render = (node: React.ReactNode) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="vi" messages={vi} timeZone="Asia/Ho_Chi_Minh">
      {node}
    </NextIntlClientProvider>,
  );
const many = (n: number) => Array.from({ length: n }, (_, i) => pay(i + 1, (n - i) * 1_000_000, i === 0 ? 3_200_000 : 0));

describe("PeopleBarPanel", () => {
  it("lists the top 6 and a 'Còn lại' row with 8 or more people, on one scale, with no row link", () => {
    const out = render(<PeopleBarPanel panel={buildPayPeoplePanel(many(11))} viewAllHref="/x#t" />);
    expect(out).toContain("Lương theo giáo viên");
    expect((out.match(/data-testid="pc-people-pay-row-\d"/g) ?? []).length).toBe(6);
    expect(out).toContain("Còn lại (5 giáo viên)");
    expect(out).toContain('data-testid="pc-people-pay-all"');
    expect(out).not.toMatch(/<a [^>]*aria-label/); // bars are never links
    expect(out).toContain("--bar:100%"); // the largest bar (the summed rest row is 5 people, smaller than the first)
  });
  it("lists everyone with 7 people or fewer and no 'Xem tất cả'", () => {
    const out = render(<PeopleBarPanel panel={buildPayPeoplePanel(many(7))} viewAllHref="/x#t" />);
    expect((out.match(/data-testid="pc-people-pay-row-\d"/g) ?? []).length).toBe(7);
    expect(out).not.toContain("Còn lại");
    expect(out).not.toContain("pc-people-pay-all");
  });
  it("shows the provisional amount as text under the name and in the accessible name, never in the bar", () => {
    const out = render(<PeopleBarPanel panel={buildPayPeoplePanel([pay(1, 10_000_000, 3_200_000), pay(2, 5_000_000)])} viewAllHref="/x#t" />);
    expect(out).toContain("Tạm tính: 3,2 triệu (chưa duyệt)");
    expect(out).toMatch(/aria-label="Giáo viên 1 \(Mẫu\): đã duyệt 10\.000\.000\s₫, 67% tổng đã duyệt\. Tạm tính 3\.200\.000\s₫, chưa duyệt, không nằm trong thanh\./);
    expect(out).toContain("--bar:100%");
    expect(out).toContain("--bar:50%");
    expect(out).not.toContain("--bar:6"); // 13,2 triệu would be 132% if added
  });
  it("keeps the sign of a negative approved amount and shows a negative provisional amount, with no share", () => {
    const out = render(<PeopleBarPanel panel={buildPayPeoplePanel([pay(1, 1_000_000), pay(2, -500_000, -300_000)])} viewAllHref="/x#t" />);
    expect(out).toContain("-500 nghìn");
    expect(out).toContain("Tạm tính: -300 nghìn (chưa duyệt)");
    expect(out).toMatch(/aria-label="Giáo viên 2 \(Mẫu\): đã duyệt -500\.000\s₫\. Tạm tính -300\.000\s₫/);
    expect(out).not.toContain("tổng đã duyệt");
  });
  it("uses the salesperson wording for commission", () => {
    const out = render(<PeopleBarPanel panel={buildCommissionPeoplePanel(Array.from({ length: 9 }, (_, i) => com(i + 1, (10 - i) * 1_000_000)))} viewAllHref="/x#t" />);
    expect(out).toContain("Hoa hồng theo tư vấn viên");
    expect(out).toContain("Còn lại (3 tư vấn viên)");
  });
  it("shows a placeholder for a name that could not be read", () => {
    const out = render(<PeopleBarPanel panel={buildPayPeoplePanel([{ ...pay(1, 1_000_000), name: null }])} viewAllHref="/x#t" />);
    expect(out).toContain("Chưa rõ tên");
  });
});

describe("PeopleTable", () => {
  it("has every person and a Tạm tính column", () => {
    const out = render(<PeopleTable panel={buildPayPeoplePanel(many(11))} />);
    expect((out.match(/data-testid="pc-people-pay-trow"/g) ?? []).length).toBe(11);
    expect(out).toContain("Tạm tính");
    expect(out).toContain("Tổng cộng");
    expect(out).not.toContain("<a ");
  });
  it("shows negative approved and provisional amounts in the cells and the total row", () => {
    const out = render(<PeopleTable panel={buildPayPeoplePanel([pay(1, 1_000_000), pay(2, -500_000, -300_000)])} />);
    expect(out).toMatch(/-500\.000\s₫/);
    expect(out).toMatch(/-300\.000\s₫/);
    expect(out.match(/-300\.000\s₫/g)?.length).toBe(2); // the person's cell and the total row
  });
  it("adds the unpriced column for pay only when some line has no rate", () => {
    expect(render(<PeopleTable panel={buildPayPeoplePanel([pay(1, 1_000_000, 0, 2)])} />)).toContain("Dòng chưa có đơn giá");
    expect(render(<PeopleTable panel={buildPayPeoplePanel([pay(1, 1_000_000)])} />)).not.toContain("Dòng chưa có đơn giá");
  });
});
