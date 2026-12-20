import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { writeXlsx } from "@/lib/xlsx/write";
import vi from "../../../messages/vi.json";
import { promotionFileName, promotionSheets } from "./export";
import { makePromotionExportLabels } from "./labels";
import { buildPromotionModel } from "./model";

const labels = makePromotionExportLabels((key, values) => {
  let v: unknown = vi.promotionReport;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});
const model = buildPromotionModel({
  months: ["2026-01"],
  branches: [{ id: "b1", name: "Cơ sở 1 (mẫu)" }],
  discounts: [
    { branchId: "b1", month: "2026-01", type: "promotion", count: 1, amountVnd: 1_234_567 },
    { branchId: "b1", month: "2026-01", type: "manual", count: 1, amountVnd: 200_000 },
  ],
  referrals: [{ branchId: "b1", month: "2026-01", recorded: 2, enrolled: 1, rewarded: 1, rewardValueVnd: 300_000 }],
});
const report = {
  from: "2026-01",
  to: "2026-01",
  ...model,
  promotions: [{ promotionId: "p1", name: "Ưu đãi mẫu", kind: "promotion" as const, timesUsed: 1, amountVnd: 1_234_567 }],
  details: {
    discounts: [{ branchName: "Cơ sở 1 (mẫu)", savedOn: "2026-01-09", studentCode: "HV-1", studentName: "Học Viên Mẫu", courseName: "Khóa mẫu", type: "promotion" as const, sourceName: "Ưu đãi mẫu", amountVnd: 1_234_567 }],
    referrals: [{ branchName: "Cơ sở 1 (mẫu)", recordedOn: "2026-01-05", studentCode: "HV-2", studentName: "Học Viên Giới Thiệu", enrolled: true, rewarded: true, rewardKind: "gift" as const, rewardValueVnd: null }],
  },
};

describe("promotion report export", () => {
  it("names the file with the report, the range and the day of export", () => {
    expect(promotionFileName("2026-01", "2026-01", "2026-02-03", "discounts")).toBe("giam-gia-2026-01-20260203.xlsx");
    expect(promotionFileName("2025-11", "2026-01", "2026-02-03", "referrals")).toBe("gioi-thieu-2025-11-2026-01-20260203.xlsx");
    expect(promotionFileName("2026-01", "2026-01", "2026-02-03", "promotions")).toBe("uu-dai-2026-01-20260203.xlsx");
    expect(promotionFileName("2026-01", "2026-01", "2026-02-03", null)).toBe("uu-dai-giam-gia-gioi-thieu-2026-01-20260203.xlsx");
  });
  it("downloads each report on its own, or all three together", () => {
    expect(promotionSheets(report, labels, "discounts").map((s) => s.name)).toEqual(["Giảm giá theo tháng", "Danh sách giảm giá"]);
    expect(promotionSheets(report, labels, "referrals").map((s) => s.name)).toEqual(["Giới thiệu theo tháng", "Danh sách giới thiệu"]);
    expect(promotionSheets(report, labels, "promotions").map((s) => s.name)).toEqual(["Số lần dùng ưu đãi"]);
    expect(promotionSheets(report, labels, null)).toHaveLength(5);
  });
  it("writes the same totals as the page, in whole VND, with Vietnamese headers", () => {
    const [discounts] = promotionSheets(report, labels, "discounts");
    const totalRow = discounts.rows.at(-1)!;
    expect(totalRow).toContainEqual({ vnd: 1_434_567 });
    expect(totalRow).toContainEqual({ vnd: 1_234_567 });
    expect(totalRow).toContainEqual({ vnd: 200_000 });
    const text = strFromU8(unzipSync(writeXlsx(promotionSheets(report, labels, null)))["xl/sharedStrings.xml"]);
    for (const s of ["Giảm giá ngoài chính sách", "Mã ưu đãi", "Ưu đãi anh chị em", "Học Viên Mẫu", "Quà tặng", "Tháng 1/2026", "Ưu đãi mẫu"]) expect(text).toContain(s);
  });
});
