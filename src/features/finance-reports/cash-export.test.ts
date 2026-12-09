import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { writeXlsx } from "@/lib/xlsx/write";
import vi from "../../../messages/vi.json";
import { cashFileName, cashSheets } from "./cash-export";
import { makeCashExportLabels } from "./cash-labels";
import { buildCashReport } from "./cash-model";

const labels = makeCashExportLabels((key, values) => {
  let v: unknown = vi.cashReport;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});
const model = buildCashReport({
  from: "2026-01",
  to: "2026-01",
  branches: [{ id: "b1", name: "Cơ sở 1 (mẫu)" }],
  payments: [{ branchId: "b1", month: "2026-01", method: "bank_transfer", count: 1, amountVnd: 1_234_567 }],
  refunds: [{ branchId: "b1", month: "2026-01", count: 1, amountVnd: 200_000 }],
  transfers: [],
  pauses: [],
});
const report = {
  from: "2026-01",
  to: "2026-01",
  ...model,
  details: {
    refunds: [{ branchName: "Cơ sở 1 (mẫu)", studentCode: "HV-1", studentName: "Học Viên Mẫu", courseName: "Khóa mẫu", paidOn: "2026-01-09", effectiveOn: "2026-01-08", amountVnd: 200_000, method: "cash" as const, endsEnrolment: true }],
    transfers: [],
    pauses: [],
  },
};

describe("cash report export", () => {
  it("names the file with the range and the day of export", () => {
    expect(cashFileName("2026-01", "2026-01", "2026-02-03")).toBe("thu-tien-2026-01-20260203.xlsx");
    expect(cashFileName("2025-11", "2026-01", "2026-02-03")).toBe("thu-tien-2025-11-2026-01-20260203.xlsx");
  });
  it("writes the same totals as the page, Vietnamese headers, and the lists behind them", () => {
    const sheets = cashSheets(report, labels);
    expect(sheets.map((s) => s.name)).toEqual(["Thu tiền theo tháng", "Hoàn học phí", "Chuyển khóa học, chi nhánh", "Bảo lưu"]);
    const totalRow = sheets[0].rows.at(-1)!;
    expect(totalRow).toContainEqual({ vnd: 1_234_567 });
    expect(totalRow).toContainEqual({ vnd: 1_034_567 });
    const files = unzipSync(writeXlsx(sheets));
    const text = strFromU8(files["xl/sharedStrings.xml"]);
    for (const s of ["Tiền mặt", "Chuyển khoản", "Thu sau hoàn", "Học Viên Mẫu", "Tháng 1/2026", "Từ tháng 01/2026 đến tháng 01/2026"]) expect(text).toContain(s);
  });
});
