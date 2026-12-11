import type { CashExportLabels } from "./cash-export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Export labels from the `cashReport` i18n namespace (the route passes next-intl's translator). */
export function makeCashExportLabels(t: T): CashExportLabels {
  const keys = [
    "month", "branch", "cash", "bankTransfer", "card", "other", "collected", "payments", "refundCount", "refundAmount", "net",
    "transferOutCount", "transferOutAmount", "transferInCount", "transferInAmount", "pausesStarted", "pausesEnded", "pausesActive",
    "studentCode", "studentName", "course", "paidOn", "effectiveOn", "amount", "method", "endsEnrolment", "transferOn", "direction", "kind", "startsOn", "endsOn",
  ] as const;
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const shortText = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  return {
    sheets: { summary: t("export.summarySheet"), refunds: t("export.refundsSheet"), transfers: t("export.transfersSheet"), pauses: t("export.pausesSheet") },
    period: (from, to) => t("period", { from: shortText(from), to: shortText(to) }),
    allBranches: t("allBranches"),
    totals: t("export.totals"),
    month: monthText,
    columns: Object.fromEntries(keys.map((k) => [k, t(`columns.${k}`)])) as CashExportLabels["columns"],
    method: (m) => t(`methods.${m}`),
    direction: (x) => t(`direction.${x}`),
    kind: (k) => t(`kind.${k}`),
    yes: t("export.yes"),
    no: t("export.no"),
  };
}
