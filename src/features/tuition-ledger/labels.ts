import type { LedgerExportLabels } from "./export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Export labels from the `tuitionLedger` i18n namespace (the route passes next-intl's translator). */
export function makeLedgerExportLabels(t: T): LedgerExportLabels {
  return {
    sheet: t("export.sheet"),
    columns: {
      student: t("columns.student"),
      code: t("columns.code"),
      course: t("columns.course"),
      branch: t("columns.branch"),
      salesperson: t("columns.salesperson"),
      enrolmentStatus: t("columns.enrolmentStatus"),
      agreedPrice: t("columns.agreedPrice"),
      paid: t("columns.paid"),
      balance: t("columns.balance"),
      credit: t("columns.credit"),
      status: t("columns.status"),
      nextDue: t("columns.nextDue"),
      nextDueAmount: t("columns.nextDueAmount"),
      overdueAmount: t("columns.overdueAmount"),
      overdueSince: t("columns.overdueSince"),
    },
    totals: t("export.totals"),
    truncated: (max, total) => t("export.truncated", { max, total }),
    enrolmentStatus: (s) => t(`enrolmentStatus.${s}`),
    tuitionStatus: (s) => t(`tuitionStatus.${s}`),
  };
}
