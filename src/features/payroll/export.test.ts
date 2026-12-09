import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import messages from "../../../messages/vi.json";
import { dateCellIn, payrollWorkbook, rangeText, timeRangeIn, type ExportLine, type ExportPart } from "./export";
import { makePayrollExportLabels } from "./labels";
import { renderPayStatementPdf } from "./pdf";
import type { PayStatementDetail, StatementLine, StatementPartDetail } from "./service";

const tr = createTranslator({ locale: "vi", messages, namespace: "payroll.export" });
const labels = makePayrollExportLabels((k, v) => tr(k as never, v as never));
const center = { name: "Trung tâm Mẫu", logoUrl: null, timeZone: "Asia/Ho_Chi_Minh" };

const part = (patch: Partial<ExportPart> = {}): ExportPart => ({
  statementId: "s1",
  teacherId: "t1",
  teacherName: "Nguyễn Thị Ánh Mẫu",
  branchId: "b1",
  branchName: "Chi nhánh Một",
  status: "draft",
  taughtLineCount: 2,
  adjustmentLineCount: 1,
  adjustmentsVnd: -50_000,
  totalVnd: 450_000,
  ...patch,
});
const line = (patch: Partial<ExportLine> = {}): ExportLine => ({
  statementId: "s1",
  teacherName: "Nguyễn Thị Ánh Mẫu",
  branchName: "Chi nhánh Một",
  status: "draft",
  kind: "session",
  // 2026-11-05 18:30-20:00 in Ho Chi Minh City (UTC+7).
  startsAt: "2026-11-05T11:30:00.000Z",
  endsAt: "2026-11-05T13:00:00.000Z",
  className: "Lớp Mẫu 1",
  substitute: false,
  unit: "per_session",
  quantity: 1,
  rateVnd: 250_000,
  amountVnd: 250_000,
  note: null,
  ...patch,
});

const sheets = (bytes: Uint8Array) => {
  const files = unzipSync(bytes);
  const wb = strFromU8(files["xl/workbook.xml"]);
  return {
    names: [...wb.matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => m[1]),
    strings: strFromU8(files["xl/sharedStrings.xml"]),
    sheet1: strFromU8(files["xl/worksheets/sheet1.xml"]),
    sheet2: strFromU8(files["xl/worksheets/sheet2.xml"]),
  };
};

describe("helpers", () => {
  it("shows the day and time in the tenant's time zone, not UTC", () => {
    expect(timeRangeIn("2026-11-05T11:30:00.000Z", "2026-11-05T13:00:00.000Z", "Asia/Ho_Chi_Minh")).toBe("18:30–20:00");
    // 17:30 UTC on the 5th is already the 6th in Ho Chi Minh City.
    expect(dateCellIn("2026-11-05T17:30:00.000Z", "Asia/Ho_Chi_Minh")).toEqual(dateCellIn("2026-11-06T00:00:00.000Z", "Asia/Ho_Chi_Minh"));
    expect(dateCellIn(null, "Asia/Ho_Chi_Minh")).toBeNull();
    expect(rangeText("2026-11-01", "2026-11-30")).toBe("01/11/2026 – 30/11/2026");
  });
});

describe("period workbook", () => {
  const input = {
    startsOn: "2026-11-01",
    endsOn: "2026-11-30",
    parts: [part(), part({ statementId: "s2", branchId: "b2", branchName: "Chi nhánh Hai", status: "approved", taughtLineCount: 1, adjustmentLineCount: 0, adjustmentsVnd: 0, totalVnd: 250_000 }), part({ statementId: "s3", teacherId: "t2", teacherName: "Lê Văn Mẫu", totalVnd: 100_000, adjustmentsVnd: 0, taughtLineCount: 1, adjustmentLineCount: 0 })],
    lines: [
      line(),
      line({ startsAt: "2026-11-06T11:30:00.000Z", endsAt: "2026-11-06T13:00:00.000Z", unit: "per_hour", quantity: 90, rateVnd: 180_000, amountVnd: 270_000, substitute: true }),
      line({ kind: "adjustment", startsAt: null, endsAt: null, className: null, unit: null, quantity: null, rateVnd: null, amountVnd: -50_000, note: "Đi muộn nhiều lần" }),
      line({ statementId: "s3", teacherName: "Lê Văn Mẫu", amountVnd: null, rateVnd: null, unit: null, quantity: 1 }),
    ],
  };

  it("has the Tổng hợp and Chi tiết sheets, integer VND cells, teacher and grand total rows and the draft mark", () => {
    const x = sheets(payrollWorkbook(input, center, labels));
    expect(x.names).toEqual(["Tổng hợp", "Chi tiết"]);
    expect(x.strings).toContain("Bảng lương kỳ 01/11/2026 – 30/11/2026");
    expect(x.strings).toContain("Nháp");
    expect(x.strings).toContain("Đã duyệt");
    expect(x.strings).toContain("Tổng của giáo viên");
    // Teacher 1: 450.000 + 250.000 = 700.000; grand total 700.000 + 100.000 = 800.000, as numeric VND cells (style 2).
    expect(x.sheet1).toContain('s="2"><v>700000</v>');
    expect(x.sheet1).toContain('s="2"><v>800000</v>');
    // A deduction is a negative integer amount; nothing is a float.
    expect(x.sheet2).toContain('s="2"><v>-50000</v>');
    expect(x.sheet2).not.toMatch(/<v>-?\d+\.\d+<\/v>/);
    expect(x.strings).toContain("Khấu trừ");
    expect(x.strings).toContain("Đi muộn nhiều lần");
    expect(x.strings).toContain("Chưa có đơn giá");
    expect(x.strings).toContain("Dạy thay");
    // Header plus four lines.
    expect(x.sheet2.match(/<row /g)).toHaveLength(5);
  });

  it("does not mark a file of approved parts as a draft", () => {
    const x = sheets(payrollWorkbook({ ...input, parts: [input.parts[1]], lines: [] }, center, labels));
    expect(x.strings).not.toContain("Nháp");
  });
});

const detailLine = (patch: Partial<StatementLine> = {}): StatementLine => ({
  id: "l1",
  kind: "session",
  sessionDay: "2026-11-05",
  startTime: "18:30",
  endTime: "20:00",
  className: "Lớp Mẫu 1",
  substitute: false,
  unit: "per_session",
  quantity: 1,
  rateVnd: 250_000,
  amountVnd: 250_000,
  unpriced: false,
  note: null,
  ...patch,
});
const detailPart = (patch: Partial<StatementPartDetail> = {}): StatementPartDetail => ({
  statementId: "s1",
  branchId: "b1",
  branchName: "Chi nhánh Một",
  status: "draft",
  version: 2,
  taughtLineCount: 1,
  adjustmentLineCount: 1,
  unpricedLineCount: 0,
  totalVnd: 200_000,
  canWrite: true,
  lines: [detailLine(), detailLine({ id: "l2", kind: "adjustment", sessionDay: null, startTime: null, endTime: null, className: null, unit: null, quantity: null, rateVnd: null, amountVnd: -50_000, note: "Đi muộn" })],
  ...patch,
});
const detail = (patch: Partial<PayStatementDetail> = {}): PayStatementDetail => ({
  period: { id: "p1", startsOn: "2026-11-01", endsOn: "2026-11-30", status: "in_review", version: 1 },
  teacher: { id: "t1", fullName: "Nguyễn Thị Ánh Mẫu" },
  parts: [detailPart()],
  totalVnd: 200_000,
  unpricedLineCount: 0,
  limitedToOwnBranches: false,
  canCalculate: true,
  adjustmentBranches: [],
  timeZone: "Asia/Ho_Chi_Minh",
  ...patch,
});

const hasPdftotext = (() => {
  try {
    execFileSync("pdftotext", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();
const pdfText = (pdf: Uint8Array): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "pay-pdf-"));
  try {
    const file = path.join(dir, "s.pdf");
    writeFileSync(file, pdf);
    return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).normalize("NFC");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

describe("statement PDF", () => {
  it("is a PDF", async () => {
    const pdf = await renderPayStatementPdf(detail(), center, labels);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
  });

  it.skipIf(!hasPdftotext)("shows the title, the draft mark, lines per branch, the note, full amounts and Vietnamese names", async () => {
    const text = pdfText(await renderPayStatementPdf(detail(), center, labels));
    expect(text).toContain("Phiếu lương kỳ 01/11/2026 – 30/11/2026");
    expect(text).toContain("Nháp");
    expect(text).toContain("Chi nhánh Một");
    expect(text).toContain("Nguyễn Thị Ánh Mẫu");
    expect(text).toContain("Lớp Mẫu 1");
    expect(text).toContain("Khấu trừ");
    expect(text).toContain("Đi muộn");
    expect(text).toContain("-50.000 ₫");
    expect(text).toContain("200.000 ₫");
  });

  it.skipIf(!hasPdftotext)("an approved statement carries no draft mark; a limited viewer is told the list is limited", async () => {
    const text = pdfText(await renderPayStatementPdf(detail({ parts: [detailPart({ status: "approved" })], limitedToOwnBranches: true }), center, labels));
    expect(text).not.toContain("Nháp");
    expect(text).not.toContain("NHÁP");
    expect(text).toContain("Chỉ gồm các chi nhánh bạn được xem");
  });

  it("paginates a long statement", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => detailLine({ id: `l${i}` }));
    const pdf = await renderPayStatementPdf(detail({ parts: [detailPart({ lines })] }), center, labels);
    expect(Buffer.from(pdf).toString("latin1").match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(1);
  });
});
