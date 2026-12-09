import type { EarnedOutstandingExportLabels } from "./export";
import { formatDate } from "@/lib/format/date";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Export labels from the `earnedOutstanding` i18n namespace (the route passes next-intl's translator). */
export function makeEarnedOutstandingExportLabels(t: T): EarnedOutstandingExportLabels {
  return {
    earnedSheet: t("export.earnedSheet"),
    overdueSheet: t("export.overdueSheet"),
    columns: {
      branch: t("columns.branch"),
      course: t("columns.course"),
      earnedInPeriod: t("columns.earnedInPeriod"),
      earnedToDate: t("columns.earnedToDate"),
      paid: t("columns.paid"),
      receivedNotEarned: t("columns.receivedNotEarned"),
      outstanding: t("columns.outstanding"),
      noPrice: t("columns.noPrice"),
      bucket: t("overdue.columns.bucket"),
      amount: t("overdue.columns.amount"),
      enrolments: t("overdue.columns.enrolments"),
      students: t("overdue.columns.students"),
    },
    totals: t("export.totals"),
    asOf: (monthEnd) => t("export.asOf", { date: formatDate(monthEnd) }),
    overdueAsOfToday: t("export.overdueAsOfToday"),
    bucket: (b) => t(`overdue.buckets.${b}`),
  };
}
