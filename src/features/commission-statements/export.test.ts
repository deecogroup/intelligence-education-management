import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import messages from "../../../messages/vi.json";
import { monthWorkbook, statementWorkbook } from "./export";
import { makeStatementExportLabels } from "./labels";
import { renderStatementPdf } from "./pdf";
import type { CommissionStatementDetail, CommissionStatementLine } from "./service";

const tr = createTranslator({ locale: "vi", messages, namespace: "commissionStatements" });
const labels = makeStatementExportLabels((k, v) => tr(k as never, v as never));
const center = { name: "Trung tâm Mẫu", logoUrl: null, timeZone: "Asia/Ho_Chi_Minh" };

const line = (patch: Partial<CommissionStatementLine> = {}): CommissionStatementLine => ({
  id: "l1",
  earnedOn: "2026-11-05",
  kind: "payment",
  branchId: "b1",
  enrolmentId: "e1",
  studentName: "Trần Văn Mẫu",
  studentMovedAway: false,
  courseName: "Tiếng Anh giao tiếp",
  receiptNumber: "PT-2026-000123",
  baseVnd: 2_000_000,
  amountVnd: 100_000,
  enrolmentKind: "new",
  percentBp: 500,
  fixedVnd: null,
  carriedOver: false,
  ...patch,
});

const statement = (patch: Partial<CommissionStatementDetail> = {}): CommissionStatementDetail => ({
  id: "abcdef12-0000-4000-8000-000000000001",
  version: 2,
  status: "draft",
  month: "2026-11",
  branchId: "b1",
  branchName: "Chi nhánh Một",
  salesUserId: "u1",
  salesName: "Nguyễn Thị Ánh Mẫu",
  lineCount: 2,
  revenueVnd: 1_500_000,
  linesTotalVnd: 20_000,
  tierBonusVnd: 50_000,
  totalVnd: 70_000,
  builtAt: "2026-12-01T01:00:00.000Z",
  approvedAt: null,
  approvedByName: null,
  lines: [line(), line({ id: "l2", kind: "payment_void", baseVnd: -500_000, amountVnd: -80_000, carriedOver: true, earnedOn: "2026-10-30" })],
  tier: { ruleId: "r1", thresholdVnd: 1_000_000, percentBp: 250, amountVnd: null },
  unfiledSinceBuild: 0,
  canRebuild: true,
  canDiscard: true,
  canApprove: false,
  monthEnded: true,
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

describe("statement workbook", () => {
  it("has the Tổng hợp and Chi tiết sheets, whole-VND cells and the draft mark", () => {
    const x = sheets(statementWorkbook(statement(), center, labels));
    expect(x.names).toEqual(["Tổng hợp", "Chi tiết"]);
    expect(x.strings).toContain("Bản nháp");
    expect(x.strings).toContain("Bảng hoa hồng tháng 11/2026");
    // Total 70.000 as a numeric VND cell (style 2), a negative line amount as well.
    expect(x.sheet1).toContain('s="2"><v>70000</v>');
    expect(x.sheet2).toContain('s="2"><v>-80000</v>');
    expect(x.strings).toContain("Chuyển từ tháng trước");
    expect(x.strings).toContain("Có");
  });

  it("does not mark an approved statement as a draft and shows who approved it", () => {
    const x = sheets(statementWorkbook(statement({ status: "approved", approvedAt: "2026-12-02T03:00:00Z", approvedByName: "Chủ Mẫu" }), center, labels));
    expect(x.strings).not.toContain("Bản nháp");
    expect(x.strings).toContain("Đã duyệt");
    expect(x.strings).toContain("Chủ Mẫu");
  });

  it("leaves the rate and fixed amount empty when they are hidden from the viewer", () => {
    const hidden = statement({ lines: [line({ percentBp: null, fixedVnd: null })], tier: { ruleId: "r1", thresholdVnd: null, percentBp: null, amountVnd: null } });
    const x = sheets(statementWorkbook(hidden, center, labels));
    expect(x.strings).not.toContain("5%");
    expect(x.strings).toContain("Đã đạt một bậc");
  });
});

describe("month workbook", () => {
  it("has one row per statement, a totals row, a salesperson column on the lines and marks drafts", () => {
    const a = statement();
    const b = statement({ id: "b", status: "approved", salesName: "Lê Văn Mẫu", totalVnd: -10_000, linesTotalVnd: -10_000, tierBonusVnd: 0, revenueVnd: -100_000, lineCount: 1, lines: [line({ amountVnd: -10_000 })] });
    const x = sheets(monthWorkbook([{ summary: a, lines: a.lines }, { summary: b, lines: b.lines }], labels));
    expect(x.names).toEqual(["Tổng hợp", "Chi tiết"]);
    expect(x.strings).toContain("Bản nháp");
    expect(x.strings).toContain("Tổng cộng");
    // 70.000 + (-10.000) = 60.000 in the totals row.
    expect(x.sheet1).toContain("<v>60000</v>");
    // Both statements' lines are listed (a header row and three lines), each with its salesperson.
    expect(x.sheet2.match(/<row /g)).toHaveLength(4);
    expect(x.strings).toContain("Lê Văn Mẫu");
  });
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
  const dir = mkdtempSync(path.join(tmpdir(), "statement-pdf-"));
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
    const pdf = await renderStatementPdf(statement(), center, labels);
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
  });
  it.skipIf(!hasPdftotext)("shows the title, the draft mark, full amounts and the Vietnamese names", async () => {
    const text = pdfText(await renderStatementPdf(statement(), center, labels));
    expect(text).toContain("Bảng hoa hồng tháng 11/2026");
    expect(text).toContain("Bản nháp");
    expect(text).toContain("70.000 ₫");
    expect(text).toContain("-80.000 ₫");
    expect(text).toContain("Nguyễn Thị Ánh Mẫu");
  });
  it.skipIf(!hasPdftotext)("an approved statement carries no draft mark", async () => {
    const text = pdfText(await renderStatementPdf(statement({ status: "approved", approvedAt: "2026-12-02T03:00:00Z" }), center, labels));
    expect(text).not.toContain("Bản nháp");
    expect(text).not.toContain("BẢN NHÁP");
  });
  it("paginates a long statement", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => line({ id: `l${i}` }));
    const pdf = await renderStatementPdf(statement({ lines, lineCount: 120 }), center, labels);
    expect(Buffer.from(pdf).toString("latin1").match(/\/Type \/Page\b/g)!.length).toBeGreaterThan(1);
  });
});
