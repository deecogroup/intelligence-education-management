import type { PayCommissionExportLabels } from "./pay-commission-export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Export labels from the `payCommissionReport` i18n namespace (the route passes next-intl's translator). */
export function makePayCommissionExportLabels(t: T): PayCommissionExportLabels {
  const keys = [
    "month", "branch", "approvedAmount", "approvedStatements", "approvedTeachers", "approvedSales", "provisionalDraft", "draftStatements", "draftTeachers",
    "unpricedLines", "provisionalUnfiled", "unfiledLines", "provisionalTotal",
  ] as const;
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortText = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  return {
    sheets: { pay: t("export.paySheet"), commission: t("export.commissionSheet") },
    period: (from, to) => t("period", { from: shortText(from), to: shortText(to) }),
    note: t("export.note"),
    totals: t("export.totals"),
    monthTotal: (m) => t("export.monthTotal", { month: monthText(m) }),
    month: monthText,
    columns: Object.fromEntries(keys.map((k) => [k, t(`columns.${k}`)])) as PayCommissionExportLabels["columns"],
  };
}
