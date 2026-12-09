import type { PayrollExportLabels } from "./export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** The export labels from the `payroll.export` namespace (all text from messages/vi.json). */
export function makePayrollExportLabels(t: T): PayrollExportLabels {
  return {
    title: (range) => t("title", { period: range }),
    statementTitle: (range) => t("statementTitle", { period: range }),
    draftMark: t("draftMark"),
    status: { draft: t("status.draft"), approved: t("status.approved") },
    sheets: { summary: t("sheets.summary"), detail: t("sheets.detail") },
    fields: {
      center: t("fields.center"),
      period: t("fields.period"),
      teacher: t("fields.teacher"),
      branch: t("fields.branch"),
      status: t("fields.status"),
      approvedAt: t("fields.approvedAt"),
      lineCount: t("fields.lineCount"),
      total: t("fields.total"),
      branchTotal: t("fields.branchTotal"),
    },
    columns: {
      teacher: t("columns.teacher"),
      branch: t("columns.branch"),
      status: t("columns.status"),
      taughtLines: t("columns.taughtLines"),
      adjustments: t("columns.adjustments"),
      total: t("columns.total"),
      date: t("columns.date"),
      time: t("columns.time"),
      class: t("columns.class"),
      unit: t("columns.unit"),
      quantity: t("columns.quantity"),
      rate: t("columns.rate"),
      amount: t("columns.amount"),
      kind: t("columns.kind"),
      note: t("columns.note"),
    },
    kinds: { session: t("kinds.session"), bonus: t("kinds.bonus"), deduction: t("kinds.deduction") },
    units: { per_session: t("units.per_session"), per_hour: t("units.per_hour") },
    teacherTotalRow: t("teacherTotalRow"),
    grandTotalRow: t("grandTotalRow"),
    unpriced: t("unpriced"),
    substitute: t("substitute"),
    limitedNote: t("limitedNote"),
    rate: { per_session: (amount) => t("rate.per_session", { amount }), per_hour: (amount) => t("rate.per_hour", { amount }) },
    quantity: { per_session: (n) => t("quantity.per_session", { count: n }), per_hour: (n) => t("quantity.per_hour", { count: n }) },
  };
}
