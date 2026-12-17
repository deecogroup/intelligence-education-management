// The Excel file of the promotion usage report (issue #166 AC4): per report, one set of sheets. VND as numbers. Pure.
// Discounts: month and branch by type, then the discount lines behind them. Referrals: month and branch by step, then
// the referrals behind them. Promotions: times used and total discount per promotion.
import type { XlsxCell, XlsxSheet } from "@/lib/xlsx/write";
import { DISCOUNT_TYPES, type DiscountType, type PromotionFigures, type PromotionRow, type PromotionUse } from "./model";
import type { ExportReport } from "./params";

type Report = {
  from: string;
  to: string;
  rows: PromotionRow[];
  total: PromotionFigures;
  promotions: PromotionUse[];
  details: {
    discounts: { branchName: string; savedOn: string; studentCode: string; studentName: string; courseName: string; type: DiscountType; sourceName: string | null; amountVnd: number }[];
    referrals: { branchName: string; recordedOn: string; studentCode: string; studentName: string; enrolled: boolean; rewarded: boolean; rewardKind: "discount" | "gift" | null; rewardValueVnd: number | null }[];
  };
};

export type PromotionExportLabels = {
  sheets: { discounts: string; discountLines: string; referrals: string; referralList: string; promotions: string };
  referralsNote: string;
  period: (from: string, to: string) => string;
  allBranches: string;
  totals: string;
  month: (m: string) => string;
  type: (t: DiscountType) => string;
  columns: Record<"month" | "branch" | "discountVnd" | "discountCount" | "recorded" | "enrolled" | "rewarded" | "rewardValue" | "date" | "studentCode" | "studentName" | "course" | "type" | "source" | "amount" | "reward" | "promotion" | "timesUsed" | "totalDiscount", string>;
  rewardKind: (k: "discount" | "gift") => string;
  yes: string;
  no: string;
  unknownPromotion: string;
};

/** `giam-gia-<part>-YYYY-MM-YYYY-MM-<today>.xlsx` (one month: `giam-gia-<part>-YYYY-MM-<today>.xlsx`; the whole file has no part). */
export const promotionFileName = (from: string, to: string, today: string, part: ExportReport | null) => {
  const word = { discounts: "giam-gia", referrals: "gioi-thieu", promotions: "uu-dai" }[part ?? "discounts"];
  return `${part === null ? "uu-dai-giam-gia-gioi-thieu" : word}-${from === to ? from : `${from}-${to}`}-${today.replaceAll("-", "")}.xlsx`;
};

const d = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

export function promotionSheets(r: Report, l: PromotionExportLabels, part: ExportReport | null): XlsxSheet[] {
  const c = l.columns;
  const vnd = (n: number): XlsxCell => ({ vnd: n });
  const rowName = (x: PromotionRow) => (x.branchId === null ? l.allBranches : x.branchName);
  const discounts: XlsxSheet[] = [
    {
      name: l.sheets.discounts,
      rows: [
        [l.period(r.from, r.to)],
        [c.month, c.branch, ...DISCOUNT_TYPES.map(l.type), c.discountVnd, c.discountCount],
        ...r.rows.map((x): XlsxCell[] => [l.month(x.month), rowName(x), ...DISCOUNT_TYPES.map((t) => vnd(x.byTypeVnd[t])), vnd(x.discountVnd), x.discountCount]),
        [l.totals, null, ...DISCOUNT_TYPES.map((t) => vnd(r.total.byTypeVnd[t])), vnd(r.total.discountVnd), r.total.discountCount],
      ],
      widths: [14, 22, 16, 16, 16, 16, 16, 18, 12],
    },
    {
      name: l.sheets.discountLines,
      rows: [
        [c.branch, c.date, c.studentCode, c.studentName, c.course, c.type, c.source, c.amount],
        ...r.details.discounts.map((x): XlsxCell[] => [x.branchName, d(x.savedOn), x.studentCode, x.studentName, x.courseName, l.type(x.type), x.sourceName, vnd(x.amountVnd)]),
      ],
      widths: [22, 14, 14, 26, 26, 22, 24, 16],
    },
  ];
  const referrals: XlsxSheet[] = [
    {
      name: l.sheets.referrals,
      rows: [
        [l.period(r.from, r.to)],
        [l.referralsNote],
        [c.month, c.branch, c.recorded, c.enrolled, c.rewarded, c.rewardValue],
        ...r.rows.map((x): XlsxCell[] => [l.month(x.month), rowName(x), x.recorded, x.enrolled, x.rewarded, vnd(x.rewardValueVnd)]),
        [l.totals, null, r.total.recorded, r.total.enrolled, r.total.rewarded, vnd(r.total.rewardValueVnd)],
      ],
      widths: [14, 22, 12, 12, 12, 18],
    },
    {
      name: l.sheets.referralList,
      rows: [
        [c.branch, c.date, c.studentCode, c.studentName, c.enrolled, c.rewarded, c.reward],
        ...r.details.referrals.map((x): XlsxCell[] => [x.branchName, d(x.recordedOn), x.studentCode, x.studentName, x.enrolled ? l.yes : l.no, x.rewarded ? l.yes : l.no, x.rewardKind ? l.rewardKind(x.rewardKind) : null]),
      ],
      widths: [22, 14, 14, 26, 12, 12, 18],
    },
  ];
  const promotions: XlsxSheet[] = [
    {
      name: l.sheets.promotions,
      rows: [
        [l.period(r.from, r.to)],
        [c.promotion, c.type, c.timesUsed, c.totalDiscount],
        ...[...r.promotions]
          .sort((a, b) => b.timesUsed - a.timesUsed || (a.name ?? "").localeCompare(b.name ?? "", "vi"))
          .map((x): XlsxCell[] => [x.name ?? l.unknownPromotion, l.type(x.kind), x.timesUsed, vnd(x.amountVnd)]),
        [l.totals, null, r.promotions.reduce((n, x) => n + x.timesUsed, 0), vnd(r.promotions.reduce((n, x) => n + x.amountVnd, 0))],
      ],
      widths: [30, 22, 12, 18],
    },
  ];
  if (part === "discounts") return discounts;
  if (part === "referrals") return referrals;
  if (part === "promotions") return promotions;
  return [...discounts, ...referrals, ...promotions];
}
