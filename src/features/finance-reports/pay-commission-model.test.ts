import { describe, expect, it } from "vitest";
import { buildPayCommissionReport, type CommissionDbRow, type PayDbRow } from "./pay-commission-model";
import { payCommissionFileName, payCommissionSheets, type PayCommissionExportLabels } from "./pay-commission-export";

const pay = (o: Partial<PayDbRow> & { branchId: string; month: string }): PayDbRow => ({
  approvedVnd: 0, approvedStatementCount: 0, approvedTeacherCount: 0, draftVnd: 0, draftStatementCount: 0, draftTeacherCount: 0, unpricedLineCount: 0, ...o,
});
const com = (o: Partial<CommissionDbRow> & { branchId: string; month: string }): CommissionDbRow => ({
  approvedVnd: 0, approvedStatementCount: 0, approvedSalesCount: 0, draftVnd: 0, draftStatementCount: 0, unfiledVnd: 0, unfiledLineCount: 0, ...o,
});

describe("buildPayCommissionReport", () => {
  const payRows = [
    pay({ branchId: "b1", month: "2026-01", approvedVnd: 5_000_000, approvedStatementCount: 2, approvedTeacherCount: 2 }),
    pay({ branchId: "b2", month: "2026-01", approvedVnd: -200_000, approvedStatementCount: 1, approvedTeacherCount: 1 }),
    pay({ branchId: "b1", month: "2026-02", draftVnd: 1_000_000, draftStatementCount: 1, draftTeacherCount: 1, unpricedLineCount: 3 }),
  ];
  const r = buildPayCommissionReport({ from: "2026-01", to: "2026-03", branchIds: ["b1", "b2"], pay: payRows, commission: null });

  it("fills every month x branch with zeros, month by month", () => {
    expect(r.months).toEqual(["2026-01", "2026-02", "2026-03"]);
    expect(r.pay.rows.map((x) => `${x.month}|${x.branchId}`)).toEqual(["2026-01|b1", "2026-01|b2", "2026-02|b1", "2026-02|b2", "2026-03|b1", "2026-03|b2"]);
    const empty = r.pay.rows.find((x) => x.month === "2026-03" && x.branchId === "b2")!;
    expect(empty).toMatchObject({ approvedVnd: 0, draftVnd: 0, provisional: false, unpricedLineCount: 0 });
  });
  it("adds totals per month and over the range, negatives included", () => {
    expect(r.pay.byMonth["2026-01"].approvedVnd).toBe(4_800_000);
    expect(r.pay.total.approvedVnd).toBe(4_800_000);
    expect(r.pay.total.approvedStatementCount).toBe(3);
    expect(r.pay.total.unpricedLineCount).toBe(3);
  });
  it("keeps draft apart from approved and flags provisional", () => {
    const feb = r.pay.rows.find((x) => x.month === "2026-02" && x.branchId === "b1")!;
    expect(feb).toMatchObject({ approvedVnd: 0, draftVnd: 1_000_000, provisional: true });
    expect(r.pay.total).toMatchObject({ approvedVnd: 4_800_000, draftVnd: 1_000_000, provisional: true });
    expect(r.pay.byMonth["2026-01"].provisional).toBe(false);
  });
  it("has no commission part when hidden", () => {
    expect(r.commission).toBeNull();
  });
  it("commission: provisional = draft + unfiled, flag from drafts or unfiled lines", () => {
    const c = buildPayCommissionReport({
      from: "2026-01", to: "2026-02", branchIds: ["b1"], pay: [],
      commission: [
        com({ branchId: "b1", month: "2026-01", approvedVnd: 900_000, approvedStatementCount: 1, approvedSalesCount: 1 }),
        com({ branchId: "b1", month: "2026-02", draftVnd: 300_000, draftStatementCount: 1, unfiledVnd: 50_000, unfiledLineCount: 2 }),
      ],
    }).commission!;
    expect(c.rows[0]).toMatchObject({ approvedVnd: 900_000, provisionalVnd: 0, provisional: false });
    expect(c.rows[1]).toMatchObject({ approvedVnd: 0, provisionalVnd: 350_000, provisional: true });
    expect(c.total).toMatchObject({ approvedVnd: 900_000, draftVnd: 300_000, unfiledVnd: 50_000, provisionalVnd: 350_000 });
    const onlyUnfiled = buildPayCommissionReport({ from: "2026-01", to: "2026-01", branchIds: ["b1"], pay: [], commission: [com({ branchId: "b1", month: "2026-01", unfiledVnd: 10, unfiledLineCount: 1 })] });
    expect(onlyUnfiled.commission!.total.provisional).toBe(true);
  });
  it("ignores rows of branches outside the list", () => {
    const x = buildPayCommissionReport({ from: "2026-01", to: "2026-01", branchIds: ["b1"], pay: [pay({ branchId: "other", month: "2026-01", approvedVnd: 9 })], commission: null });
    expect(x.pay.total.approvedVnd).toBe(0);
  });
});

const labels: PayCommissionExportLabels = {
  sheets: { pay: "Lương giáo viên", commission: "Hoa hồng" },
  period: (a, b) => `${a}-${b}`, note: "n", totals: "Tổng", monthTotal: (m) => `Cộng ${m}`, month: (m) => m,
  columns: new Proxy({}, { get: (_t, k) => String(k) }) as PayCommissionExportLabels["columns"],
};

describe("payCommissionSheets", () => {
  const base = { from: "2026-01", to: "2026-01", months: ["2026-01"], branches: [{ id: "b1", name: "A" }, { id: "b2", name: "B" }] };
  const payPart = buildPayCommissionReport({ from: "2026-01", to: "2026-01", branchIds: ["b1", "b2"], pay: [pay({ branchId: "b1", month: "2026-01", approvedVnd: 7 })], commission: [] });
  it("one sheet per visible section", () => {
    expect(payCommissionSheets({ ...base, pay: payPart.pay, commission: null }, labels).map((s) => s.name)).toEqual(["Lương giáo viên"]);
    expect(payCommissionSheets({ ...base, pay: payPart.pay, commission: payPart.commission }, labels).map((s) => s.name)).toEqual(["Lương giáo viên", "Hoa hồng"]);
  });
  it("adds a month total with several branches and the range total last", () => {
    const rows = payCommissionSheets({ ...base, pay: payPart.pay, commission: null }, labels)[0].rows;
    expect(rows.map((r) => r[0])).toEqual(["2026-01-2026-01", "n", "month", "2026-01", "2026-01", "Cộng 2026-01", "Tổng"]);
  });
  it("names the file without names", () => {
    expect(payCommissionFileName("2026-01", "2026-03", "2026-12-09")).toBe("luong-hoa-hong-2026-01_2026-03-2026-12-09.xlsx");
  });
});
