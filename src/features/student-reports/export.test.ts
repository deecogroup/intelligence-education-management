import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { writeXlsx } from "@/lib/xlsx/write";
import vi from "../../../messages/vi.json";
import { studentReportFileName, studentReportSheets } from "./export";
import { makeStudentReportExportLabels } from "./labels";
import { buildStudentReport } from "./model";

const labels = makeStudentReportExportLabels((key, values) => {
  let v: unknown = vi.studentReport;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});
const report = buildStudentReport({
  from: "2026-01",
  to: "2026-02",
  branches: [{ id: "b1", name: "Chi nhánh 1 (Mẫu)" }, { id: "b2", name: "Chi nhánh 2 (Mẫu)" }],
  enrolments: [{ branchId: "b1", month: "2026-01", kind: "new", count: 2 }],
  leavers: [{ branchId: "b2", month: "2026-02", reason: "none", count: 1 }],
});

describe("studentReportFileName", () => {
  it("names one month and a range", () => {
    expect(studentReportFileName("2026-01", "2026-01", "2026-03-05")).toBe("hoc-vien-2026-01-20260305.xlsx");
    expect(studentReportFileName("2026-01", "2026-03", "2026-03-05")).toBe("hoc-vien-2026-01-2026-03-20260305.xlsx");
  });
});

describe("studentReportSheets", () => {
  const sheets = studentReportSheets(
    { ...report, from: "2026-01", to: "2026-02" },
    [{ month: "2026-01", branchName: "Chi nhánh 1 (Mẫu)", kind: "new", studentCode: "HV1", studentName: "Học Viên Mẫu", courseName: "Khóa Mẫu", startDate: "2026-01-05", salespersonName: null }],
    [{ month: "2026-02", branchName: "Chi nhánh 2 (Mẫu)", studentCode: null, studentName: null, leftOn: "2026-02-10", leavingReason: null, returnedOn: null }],
    labels,
  );
  it("has the three sheets in order", () => {
    expect(sheets.map((s) => s.name)).toEqual(["Tổng hợp", "Ghi danh", "Ngừng học"]);
  });
  it("sheet 1 has a header, branch rows, a combined row per month for several branches and a total", () => {
    const rows = sheets[0].rows;
    expect(rows[1]).toHaveLength(13);
    // 1 title + 1 header + 2 months x (2 branches + combined) + total
    expect(rows).toHaveLength(2 + 6 + 1);
    expect(rows[rows.length - 1].slice(2, 6)).toEqual([2, 0, 0, 1]);
  });
  it("lists carry no money columns and the file is a workbook", () => {
    expect(sheets[1].rows[0]).toHaveLength(8);
    expect(sheets[2].rows[1][6]).toBe("Chưa quay lại");
    const text = strFromU8(unzipSync(writeXlsx(sheets))["xl/sharedStrings.xml"]);
    expect(text).toContain("Chưa ghi lý do");
  });
});
