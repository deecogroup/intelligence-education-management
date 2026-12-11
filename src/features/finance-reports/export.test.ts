import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { writeXlsx } from "@/lib/xlsx/write";
import vi from "../../../messages/vi.json";
import { earnedOutstandingFileName, earnedOutstandingSheets } from "./export";
import { makeEarnedOutstandingExportLabels } from "./labels";

const labels = makeEarnedOutstandingExportLabels((key, values) => {
  let v: unknown = vi.earnedOutstanding;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});

const report = {
  month: "2026-01",
  monthEnd: "2026-01-31",
  rows: [{ branchName: "Cơ sở 1 (mẫu)", courseName: "Khóa mẫu", earnedInPeriodVnd: 3_000_000, earnedToDateVnd: 3_000_000, paidVnd: 4_000_000, receivedNotEarnedVnd: 1_000_000, outstandingVnd: 0, noPriceCount: 0 }],
  total: { earnedInPeriodVnd: 3_000_000, earnedToDateVnd: 3_000_000, paidVnd: 4_000_000, receivedNotEarnedVnd: 1_000_000, outstandingVnd: 0, noPriceCount: 0 },
  overdue: {
    buckets: [
      { bucket: "0-7" as const, amountVnd: 10, enrolmentCount: 1, studentCount: 1 },
      { bucket: "8-30" as const, amountVnd: 0, enrolmentCount: 0, studentCount: 0 },
      { bucket: "30+" as const, amountVnd: 20, enrolmentCount: 2, studentCount: 1 },
    ],
    total: { amountVnd: 30, enrolmentCount: 3, studentCount: 2 },
  },
};

describe("earned and outstanding export", () => {
  it("names the file with the month and the day of export", () => {
    expect(earnedOutstandingFileName("2026-01", "2026-12-07")).toBe("doanh-thu-cong-no-2026-01-20261207.xlsx");
  });
  it("has the earned sheet (header, a row per course, totals) and the overdue sheet (three buckets, total)", () => {
    const sheets = earnedOutstandingSheets(report, labels);
    expect(sheets).toHaveLength(2);
    expect(sheets[0].rows).toHaveLength(4); // title, header, one course, totals
    expect(sheets[1].rows).toHaveLength(6); // title, header, three buckets, total
    expect(sheets[0].rows[2]).toEqual(["Cơ sở 1 (mẫu)", "Khóa mẫu", { vnd: 3_000_000 }, { vnd: 3_000_000 }, { vnd: 4_000_000 }, { vnd: 1_000_000 }, { vnd: 0 }, 0]);
    expect(sheets[1].rows[5]).toEqual(["Tổng cộng", { vnd: 30 }, 3, 2]);
    const text = strFromU8(unzipSync(writeXlsx(sheets))["xl/sharedStrings.xml"]);
    expect(text).toContain("Số liệu đến hết ngày 31/01/2026");
    expect(text).toContain("Trên 30 ngày");
  });
});
