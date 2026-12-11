import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { writeXlsx } from "@/lib/xlsx/write";
import type { TuitionLedgerExport, TuitionLedgerRow } from "@/modules/records/ledger";
import { ledgerFileName, ledgerSheet, type LedgerExportLabels } from "./export";

const labels: LedgerExportLabels = {
  sheet: "Sổ học phí",
  columns: {
    student: "Học viên", code: "Mã học viên", course: "Khóa học", branch: "Chi nhánh", salesperson: "Tư vấn viên",
    enrolmentStatus: "Trạng thái ghi danh", agreedPrice: "Học phí áp dụng", paid: "Đã đóng", balance: "Còn phải đóng", credit: "Đóng dư",
    status: "Trạng thái học phí", nextDue: "Hạn đóng tiếp theo", nextDueAmount: "Số tiền đợt tiếp theo",
    overdueAmount: "Số tiền quá hạn", overdueSince: "Quá hạn từ ngày",
  },
  totals: "Tổng cộng",
  truncated: (max, total) => `Chỉ có ${max} dòng đầu trong ${total}`,
  enrolmentStatus: (s) => `E:${s}`,
  tuitionStatus: (s) => `T:${s}`,
};

const row = (o: Partial<TuitionLedgerRow>): TuitionLedgerRow => ({
  enrolmentId: "e", enrolmentStatus: "active", startDate: "2026-01-01", studentId: "s", studentCode: "HV001", studentName: "Học Viên Mẫu",
  courseId: "c", courseName: "Khóa Mẫu", branchId: "b", branchName: "Cơ sở 1 (Mẫu)", salespersonId: null, salespersonName: null,
  agreedPriceVnd: 6_000_000, paidVnd: 1_500_000, balanceVnd: 4_500_000, status: "partly_paid", nextDueDate: "2026-12-07", nextDueVnd: 2_000_000,
  overdueVnd: null, overdueSince: null, ...o,
});
const totals = { rowCount: 2, pricedCount: 2, agreedPriceVnd: 12_000_000, paidVnd: 7_000_000, balanceVnd: 4_500_000 - 500_000, outstandingVnd: 4_500_000, creditVnd: 500_000 };

describe("ledgerSheet", () => {
  it("has Vietnamese headers, VND numbers, credit in its own column and a totals row", () => {
    const data: TuitionLedgerExport = { items: [row({}), row({ agreedPriceVnd: 6_000_000, paidVnd: 6_500_000, balanceVnd: -500_000, status: "paid", nextDueDate: null, nextDueVnd: null })], totals, truncated: false };
    const sheet = ledgerSheet(data, labels);
    expect(sheet.rows[0]).toContain("Học phí áp dụng");
    expect(sheet.rows).toHaveLength(4);
    expect(sheet.rows[1].slice(6, 10)).toEqual([{ vnd: 6_000_000 }, { vnd: 1_500_000 }, { vnd: 4_500_000 }, null]);
    expect(sheet.rows[2].slice(8, 10)).toEqual([{ vnd: 0 }, { vnd: 500_000 }]);
    expect(sheet.rows[2][11]).toBeNull();
    expect(sheet.rows[1][11]).toMatchObject({ date: expect.any(Number) });
    expect(sheet.rows[3][0]).toBe("Tổng cộng");
    expect(sheet.rows[3].slice(6, 10)).toEqual([{ vnd: 12_000_000 }, { vnd: 7_000_000 }, { vnd: 4_500_000 }, { vnd: 500_000 }]);
    const xml = strFromU8(unzipSync(writeXlsx([sheet]))["xl/worksheets/sheet1.xml"]);
    expect(xml).toContain('s="2"><v>6000000</v>');
  });

  it("has the overdue amount and since date columns (#257), empty when nothing is overdue", () => {
    const data: TuitionLedgerExport = { items: [row({ overdueVnd: 2_000_000, overdueSince: "2026-11-01" }), row({})], totals, truncated: false };
    const sheet = ledgerSheet(data, labels);
    expect(sheet.rows[0].slice(13)).toEqual(["Số tiền quá hạn", "Quá hạn từ ngày"]);
    expect(sheet.rows[1].slice(13)).toEqual([{ vnd: 2_000_000 }, { date: expect.any(Number) }]);
    expect(sheet.rows[2].slice(13)).toEqual([null, null]);
    expect(sheet.rows[3]).toHaveLength(sheet.rows[0].length);
    expect(sheet.widths).toHaveLength(sheet.rows[0].length);
  });

  it("adds a note row only when the cap cut the list", () => {
    const base = { items: [row({})], totals: { ...totals, rowCount: 12_000 } };
    expect(ledgerSheet({ ...base, truncated: false }, labels).rows).toHaveLength(3);
    const cut = ledgerSheet({ ...base, truncated: true }, labels).rows;
    expect(cut.at(-1)).toEqual(["Chỉ có 10000 dòng đầu trong 12000"]);
  });

  it("names the file so-hoc-phi-YYYYMMDD.xlsx", () => {
    expect(ledgerFileName("2026-12-07")).toBe("so-hoc-phi-20261207.xlsx");
  });
});
