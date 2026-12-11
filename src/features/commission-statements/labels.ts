import { formatVnd } from "@/lib/format/money";
import { percentText, type StatementExportLabels } from "./export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** The export labels from the `commissionStatements` namespace (all text from messages/vi.json). */
export function makeStatementExportLabels(t: T): StatementExportLabels {
  const threshold = (v: number | null) => (v === null ? "" : formatVnd(v));
  return {
    title: (monthText) => t("export.title", { month: monthText }),
    draftMark: t("export.draftMark"),
    status: { draft: t("status.draft"), approved: t("status.approved") },
    sheets: { summary: t("export.sheets.summary"), detail: t("export.sheets.detail") },
    fields: {
      center: t("export.fields.center"),
      branch: t("export.fields.branch"),
      salesperson: t("export.fields.salesperson"),
      month: t("export.fields.month"),
      status: t("export.fields.status"),
      approvedBy: t("export.fields.approvedBy"),
      approvedAt: t("export.fields.approvedAt"),
      lineCount: t("export.fields.lineCount"),
      revenue: t("export.fields.revenue"),
      linesTotal: t("export.fields.linesTotal"),
      tierBonus: t("export.fields.tierBonus"),
      total: t("export.fields.total"),
    },
    columns: {
      date: t("export.columns.date"),
      kind: t("export.columns.kind"),
      student: t("export.columns.student"),
      course: t("export.columns.course"),
      receipt: t("export.columns.receipt"),
      enrolmentKind: t("export.columns.enrolmentKind"),
      base: t("export.columns.base"),
      rate: t("export.columns.rate"),
      fixed: t("export.columns.fixed"),
      amount: t("export.columns.amount"),
      carriedOver: t("export.columns.carriedOver"),
      salesperson: t("export.columns.salesperson"),
      status: t("export.columns.status"),
      lineCount: t("export.columns.lineCount"),
      revenue: t("export.columns.revenue"),
      linesTotal: t("export.columns.linesTotal"),
      tierBonus: t("export.columns.tierBonus"),
      total: t("export.columns.total"),
    },
    kinds: { payment: t("kinds.payment"), payment_void: t("kinds.payment_void"), refund: t("kinds.refund") },
    enrolmentKinds: { new: t("enrolmentKinds.new"), renewal: t("enrolmentKinds.renewal") },
    carriedOverMark: t("export.carriedOverMark"),
    totalsRow: t("export.totalsRow"),
    studentMovedAway: t("detail.moved"),
    tierText: (tier) => {
      if (tier.percentBp !== null) return t("export.tierPercent", { threshold: threshold(tier.thresholdVnd), percent: percentText(tier.percentBp) });
      if (tier.amountVnd !== null) return t("export.tierFixed", { threshold: threshold(tier.thresholdVnd), amount: formatVnd(tier.amountVnd) });
      return t("export.tierHidden");
    },
    percent: (bp) => `${percentText(bp)}%`,
  };
}
