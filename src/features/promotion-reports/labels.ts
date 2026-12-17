import type { PromotionExportLabels } from "./export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Export labels from the `promotionReport` i18n namespace (the route passes next-intl's translator). */
export function makePromotionExportLabels(t: T): PromotionExportLabels {
  const keys = ["month", "branch", "discountVnd", "discountCount", "recorded", "enrolled", "rewarded", "rewardValue", "date", "studentCode", "studentName", "course", "type", "source", "amount", "reward", "promotion", "timesUsed", "totalDiscount"] as const;
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortText = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  return {
    sheets: { discounts: t("export.discountsSheet"), discountLines: t("export.discountLinesSheet"), referrals: t("export.referralsSheet"), referralList: t("export.referralListSheet"), promotions: t("export.promotionsSheet") },
    referralsNote: t("export.referralsNote"),
    period: (from, to) => t("period", { from: shortText(from), to: shortText(to) }),
    allBranches: t("allBranches"),
    totals: t("export.totals"),
    month: monthText,
    type: (x) => t(`types.${x}`),
    columns: Object.fromEntries(keys.map((k) => [k, t(`columns.${k}`)])) as PromotionExportLabels["columns"],
    rewardKind: (k) => t(`rewardKind.${k}`),
    yes: t("export.yes"),
    no: t("export.no"),
    unknownPromotion: t("promotionUnknown"),
  };
}
