import type { StudentReportExportLabels } from "./export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Export labels from the `studentReport` i18n namespace (the route passes next-intl's translator). */
export function makeStudentReportExportLabels(t: T): StudentReportExportLabels {
  const keys = ["month", "branch", "new", "renewal", "returning", "left", "none", "kind", "studentCode", "studentName", "course", "startDate", "salesperson", "leftOn", "reason", "returnedOn"] as const;
  const shortText = (m: string) => t("monthShort", { month: m.slice(5), year: m.slice(0, 4) });
  return {
    sheets: { summary: t("export.summarySheet"), enrolments: t("export.enrolmentsSheet"), leavers: t("export.leaversSheet") },
    period: (from, to) => t("period", { from: shortText(from), to: shortText(to) }),
    allBranches: t("allBranches"),
    totals: t("export.totals"),
    month: (m) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) }),
    columns: Object.fromEntries(keys.map((k) => [k, t(`columns.${k}`)])) as StudentReportExportLabels["columns"],
    kind: (k) => t(`kinds.${k}`),
    reason: (r) => t(`reasons.${r}`),
    stillLeft: t("export.stillLeft"),
  };
}
