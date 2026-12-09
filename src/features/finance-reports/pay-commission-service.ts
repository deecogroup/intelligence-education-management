import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { branch, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { authorize, can, ForbiddenError } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeXlsx } from "@/lib/xlsx/write";
import { monthBounds } from "./cash-params";
import {
  buildPayCommissionReport,
  type CommissionCell,
  type CommissionDbRow,
  type PayCell,
  type PayCommissionReportModel,
  type PayDbRow,
} from "./pay-commission-model";
import { payCommissionFileName, payCommissionSheets, type PayCommissionExportLabels } from "./pay-commission-export";

// Pay and commission per month and branch (issue #170, migration 0099). The database functions
// app_pay_report_months / app_commission_report_months do the aggregation and refuse the wrong
// roles; row security scopes the branches. authorize() comes first so a refusal is a 403, never an
// empty report. Commission is read only when the caller may see it: `commission: null` otherwise.

/** The request is malformed (a branch id that is not a UUID, a bad month): `validation.invalid`. */
export class PayCommissionFilterError extends Error {
  readonly code = "validation.invalid" as const;
  constructor() {
    super("pay and commission report: invalid filter");
    this.name = "PayCommissionFilterError";
  }
}

type Q = { branchIds: string[]; from: string; to: string };

export type PayCommissionReport = PayCommissionReportModel & {
  from: string;
  to: string;
  zone: string;
  branchIds: string[];
  branches: { id: string; name: string }[];
};
export type { PayCell, CommissionCell };

const querySchema = z.object({
  branchIds: z.array(z.uuid()).max(1000),
  from: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  to: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
});

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

const pgCode = (e: unknown): string | undefined => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err.cause?.code ?? err.code;
};

/** The database's refusals: 42501 is a ForbiddenError, 22023 a bad filter. */
function mapError(e: unknown, ctx: StaffContext, resource: "pay_report" | "commission_report"): never {
  const code = pgCode(e);
  if (code === "42501") throw new ForbiddenError({ ctx, action: "read", resource, branchId: null, reason: "role" });
  if (code === "22023") throw new PayCommissionFilterError();
  throw e;
}

export async function getPayCommissionReport(tx: Tx, ctx: StaffContext, q: Q): Promise<PayCommissionReport> {
  // The role first, so an empty branch list never turns a refusal into an empty report.
  authorize(ctx, "read", "pay_report");
  for (const id of q.branchIds) authorize(ctx, "read", "pay_report", id);
  const parsed = querySchema.safeParse(q);
  if (!parsed.success) throw new PayCommissionFilterError();
  const showCommission = can(ctx, "read", "commission_report");
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const branchRows = q.branchIds.length ? await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, q.branchIds)) : [];
  const branches = branchRows.sort((a, b) => a.name.localeCompare(b.name, "vi") || (a.id < b.id ? -1 : 1));
  const ids = branches.map((b) => b.id);

  let pay: PayDbRow[] = [];
  let commission: CommissionDbRow[] | null = showCommission ? [] : null;
  if (ids.length > 0) {
    const { startDate } = monthBounds(q.from, q.to);
    const fromDate = startDate;
    const toDate = `${q.to}-01`;
    const arr = uuidArray(ids);
    const run = async <T>(query: SQL) => (await tx.execute(query)) as unknown as T[];
    type PayRaw = { branch_id: string; month: string; approved_vnd: string; approved_statement_count: number; approved_teacher_count: number; draft_vnd: string; draft_statement_count: number; draft_teacher_count: number; unpriced_line_count: number };
    type ComRaw = { branch_id: string; month: string; approved_vnd: string; approved_statement_count: number; approved_sales_count: number; draft_vnd: string; draft_statement_count: number; unfiled_vnd: string; unfiled_line_count: number };
    try {
      const rows = await run<PayRaw>(
        sql`select branch_id, to_char(month, 'YYYY-MM') as month, approved_vnd::text as approved_vnd, approved_statement_count, approved_teacher_count,
                   draft_vnd::text as draft_vnd, draft_statement_count, draft_teacher_count, unpriced_line_count
              from app_pay_report_months(${arr}, ${fromDate}::date, ${toDate}::date)`,
      );
      pay = rows.map((r) => ({
        branchId: r.branch_id,
        month: r.month,
        approvedVnd: Number(r.approved_vnd),
        approvedStatementCount: r.approved_statement_count,
        approvedTeacherCount: r.approved_teacher_count,
        draftVnd: Number(r.draft_vnd),
        draftStatementCount: r.draft_statement_count,
        draftTeacherCount: r.draft_teacher_count,
        unpricedLineCount: r.unpriced_line_count,
      }));
    } catch (e) {
      mapError(e, ctx, "pay_report");
    }
    if (showCommission) {
      try {
        const rows = await run<ComRaw>(
          sql`select branch_id, to_char(month, 'YYYY-MM') as month, approved_vnd::text as approved_vnd, approved_statement_count, approved_sales_count,
                     draft_vnd::text as draft_vnd, draft_statement_count, unfiled_vnd::text as unfiled_vnd, unfiled_line_count
                from app_commission_report_months(${arr}, ${fromDate}::date, ${toDate}::date)`,
        );
        commission = rows.map((r) => ({
          branchId: r.branch_id,
          month: r.month,
          approvedVnd: Number(r.approved_vnd),
          approvedStatementCount: r.approved_statement_count,
          approvedSalesCount: r.approved_sales_count,
          draftVnd: Number(r.draft_vnd),
          draftStatementCount: r.draft_statement_count,
          unfiledVnd: Number(r.unfiled_vnd),
          unfiledLineCount: r.unfiled_line_count,
        }));
      } catch (e) {
        mapError(e, ctx, "commission_report");
      }
    }
  }
  const model = buildPayCommissionReport({ from: q.from, to: q.to, branchIds: ids, pay, commission });
  return { ...model, from: q.from, to: q.to, zone, branchIds: q.branchIds, branches };
}

/**
 * One `pay_report.exported` per exported branch and, when the commission sheet is in the file, one
 * `commission_report.exported` (entity = the branch, `branch_id` set). Never amounts, names or people.
 */
export async function recordPayCommissionExport(tx: Tx, report: PayCommissionReport, request?: AuditRequest): Promise<void> {
  const branchIds = [...new Set(report.branchIds)];
  const sections: { action: "pay_report.exported" | "commission_report.exported"; rows: { branchId: string; month: string; provisional: boolean; any: boolean }[] }[] = [
    { action: "pay_report.exported", rows: report.pay.rows.map((r) => ({ branchId: r.branchId, month: r.month, provisional: r.provisional || r.unpricedLineCount > 0, any: r.approvedStatementCount + r.draftStatementCount + r.unpricedLineCount > 0 || r.approvedVnd !== 0 || r.draftVnd !== 0 })) },
  ];
  if (report.commission) {
    sections.push({
      action: "commission_report.exported",
      rows: report.commission.rows.map((r) => ({ branchId: r.branchId, month: r.month, provisional: r.provisional, any: r.approvedStatementCount + r.draftStatementCount + r.unfiledLineCount > 0 || r.approvedVnd !== 0 || r.draftVnd !== 0 || r.unfiledVnd !== 0 })),
    });
  }
  for (const section of sections) {
    for (const branchId of branchIds) {
      const mine = section.rows.filter((r) => r.branchId === branchId);
      await writeAudit(tx, {
        action: section.action,
        entityType: "branch",
        entityId: branchId,
        branchId,
        metadata: {
          month: report.from,
          toMonth: report.to,
          rows: mine.filter((r) => r.any).length,
          includesDraft: mine.some((r) => r.provisional),
          branchCount: branchIds.length,
        },
        request,
      });
    }
  }
}

export type PayCommissionFile = { bytes: Uint8Array; fileName: string };

/** Builds the Excel file (one sheet per visible section) and its audit entries in one transaction: no file without its entries. */
export async function buildPayCommissionFile(tx: Tx, ctx: StaffContext, q: Q, labels: PayCommissionExportLabels, request?: AuditRequest, now: Date = new Date()): Promise<PayCommissionFile> {
  const report = await getPayCommissionReport(tx, ctx, q);
  await recordPayCommissionExport(tx, report, request);
  const today = todayIn(report.zone, now);
  return { bytes: writeXlsx(payCommissionSheets(report, labels)), fileName: payCommissionFileName(q.from, q.to, today) };
}
