// Pay exports (issue #143 AC4). The period's statements as Excel and one teacher's statement as PDF, for the owner,
// accountants, HR and branch managers (`read teacher_pay` at one branch at least); teachers and sales are refused (403,
// audited) before anything is looked up. The rows come from row security, so a branch manager's (or a one-branch
// HR's) file holds only their branches' parts and lines. A period or statement the caller cannot read is a 404. Each
// download writes `pay_statement.exported` in the transaction that reads the figures, before the bytes are returned:
// one entry per branch in a period file, one per part in a statement file. Drafts are included and marked.
import { eq, sql } from "drizzle-orm";
import { tenant } from "@/db";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, type PermissionContext } from "@/lib/permissions/map";
import { authorizePayroll } from "./access";
import { PDF_TYPE, payrollWorkbook, XLSX_TYPE, type ExportLine, type ExportPart, type PayrollExportLabels, type PayrollFile } from "./export";
import { exportPeriodSchema, getStatementSchema, payrollFileName } from "./form";
import { renderPayStatementPdf } from "./pdf";
import { getPayStatement, inUuids, invalid, loadPeriod, type PayrollDeps } from "./service";

async function centerOf(tx: PayrollDeps["tx"], ctx: PermissionContext) {
  const [row] = await tx.select({ name: tenant.name, logoUrl: tenant.logoUrl, timeZone: tenant.timeZone }).from(tenant).where(eq(tenant.id, ctx.tenantId));
  return { name: row?.name ?? "", logoUrl: row?.logoUrl ?? null, timeZone: row?.timeZone ?? "Asia/Ho_Chi_Minh" };
}

type PartRow = {
  id: string;
  branch_id: string;
  branch_name: string;
  teacher_id: string;
  teacher_name: string;
  status: "draft" | "approved";
  taught: number;
  adjustments: number;
  adjustments_vnd: string;
  total: string;
};

type LineRow = {
  statement_id: string;
  kind: "session" | "adjustment";
  starts_at: Date | string | null;
  ends_at: Date | string | null;
  class_name: string | null;
  substitute: boolean | null;
  unit: ExportLine["unit"];
  quantity: number | null;
  rate_vnd: string | null;
  amount_vnd: string | null;
  note: string | null;
};

const iso = (d: Date | string | null): string | null => (d === null ? null : new Date(d).toISOString());

/** AC4: the period's statements as one workbook, "Tổng hợp" and "Chi tiết", of the branches the caller reads. */
export async function exportPayrollPeriodXlsx(deps: PayrollDeps, ctx: PermissionContext, raw: unknown, labels: PayrollExportLabels): Promise<Result<PayrollFile>> {
  const { tx } = deps;
  authorizePayroll(ctx, "read");
  const parsed = exportPeriodSchema.safeParse(raw ?? {});
  if (!parsed.success) return invalid(parsed.error);
  const periodId = parsed.data.periodId.toLowerCase();
  const readable = allowedBranchIdsFor(ctx, "read", "teacher_pay");
  const period = await loadPeriod(tx, periodId);
  if (!period) return fail("payroll.period_not_found");
  // Two set-based queries; row security trims them to the caller's branches, and so does this list.
  const partRows = [
    ...(await tx.execute<PartRow>(sql`
      select s.id, s.branch_id, b.name as branch_name, s.teacher_id, t.full_name as teacher_name, s.status,
             count(l.id) filter (where l.kind = 'session')::int as taught,
             count(l.id) filter (where l.kind = 'adjustment')::int as adjustments,
             coalesce(sum(l.amount_vnd) filter (where l.kind = 'adjustment'), 0)::text as adjustments_vnd,
             coalesce(sum(l.amount_vnd), 0)::text as total
      from pay_statement s
      join branch b on b.tenant_id = s.tenant_id and b.id = s.branch_id
      join teacher t on t.tenant_id = s.tenant_id and t.id = s.teacher_id
      left join pay_statement_line l on l.tenant_id = s.tenant_id and l.statement_id = s.id
      where s.period_id = ${periodId}::uuid and s.branch_id in (${inUuids(readable)})
      group by s.id, b.name, t.id, t.full_name
      order by t.full_name, t.id, b.name, s.id`)),
  ];
  if (partRows.length === 0) return fail("pay_statement.not_found");
  const parts: ExportPart[] = partRows.map((r) => ({
    statementId: r.id,
    teacherId: r.teacher_id,
    teacherName: r.teacher_name,
    branchId: r.branch_id,
    branchName: r.branch_name,
    status: r.status,
    taughtLineCount: r.taught,
    adjustmentLineCount: r.adjustments,
    adjustmentsVnd: Number(r.adjustments_vnd),
    totalVnd: Number(r.total),
  }));
  const lineRows = [
    ...(await tx.execute<LineRow>(sql`
      select l.statement_id, l.kind, cs.starts_at, cs.ends_at, c.name as class_name,
             (cs.substitute_teacher_id = l.teacher_id) as substitute,
             l.unit, l.quantity, l.rate_vnd::text as rate_vnd, l.amount_vnd::text as amount_vnd, l.note
      from pay_statement_line l
      left join class_session cs on cs.tenant_id = l.tenant_id and cs.id = l.class_session_id
      left join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
      where l.statement_id in (${inUuids(parts.map((p) => p.statementId))})
      order by (l.kind = 'adjustment'), cs.starts_at, l.created_at, l.id`)),
  ];
  const partOf = new Map(parts.map((p) => [p.statementId, p]));
  const lines: ExportLine[] = lineRows
    .map((r) => {
      const p = partOf.get(r.statement_id)!;
      return {
        statementId: r.statement_id,
        teacherName: p.teacherName,
        branchName: p.branchName,
        status: p.status,
        kind: r.kind,
        startsAt: iso(r.starts_at),
        endsAt: iso(r.ends_at),
        className: r.class_name,
        substitute: r.substitute === true,
        unit: r.unit,
        quantity: r.quantity,
        rateVnd: r.rate_vnd === null ? null : Number(r.rate_vnd),
        amountVnd: r.amount_vnd === null ? null : Number(r.amount_vnd),
        note: r.note,
      };
    })
    // Teacher, then branch, then the order the lines were read in (sessions by time, adjustments last).
    .map((l, i) => ({ l, i, order: parts.findIndex((p) => p.statementId === l.statementId) }))
    .sort((a, b) => a.order - b.order || a.i - b.i)
    .map((x) => x.l);
  const center = await centerOf(tx, ctx);
  // One entry per branch in the file (like ledger.exported), written before the bytes are returned.
  const branchIds = [...new Set(parts.map((p) => p.branchId))].sort();
  for (const branchId of branchIds) {
    const mine = parts.filter((p) => p.branchId === branchId);
    await writeAudit(tx, {
      action: "pay_statement.exported",
      entityType: "payroll_period",
      entityId: periodId,
      branchId,
      metadata: {
        format: "xlsx",
        scope: "period",
        periodId,
        teacherId: null,
        statementCount: mine.length,
        lineCount: mine.reduce((n, p) => n + p.taughtLineCount + p.adjustmentLineCount, 0),
        includesDraft: mine.some((p) => p.status === "draft"),
        branchCount: branchIds.length,
      },
      request: deps.request,
    });
  }
  const bytes = payrollWorkbook({ startsOn: period.startsOn, endsOn: period.endsOn, parts, lines }, center, labels);
  return ok({ filename: payrollFileName("bang-luong", period.startsOn, period.endsOn, "xlsx"), contentType: XLSX_TYPE, bytes });
}

/** AC4: one teacher's statement for the period as a PDF: the parts the caller reads, lines per branch. */
export async function exportPayStatementPdf(deps: PayrollDeps, ctx: PermissionContext, raw: unknown, labels: PayrollExportLabels): Promise<Result<PayrollFile>> {
  const { tx } = deps;
  authorizePayroll(ctx, "read");
  const parsed = getStatementSchema.safeParse(raw ?? {});
  if (!parsed.success) return invalid(parsed.error);
  const detail = await getPayStatement(deps, ctx, parsed.data);
  if (!detail.ok) return detail;
  const s = detail.data;
  const center = await centerOf(tx, ctx);
  for (const part of s.parts) {
    await writeAudit(tx, {
      action: "pay_statement.exported",
      entityType: "pay_statement",
      entityId: part.statementId,
      branchId: part.branchId,
      metadata: {
        format: "pdf",
        scope: "statement",
        periodId: s.period.id,
        teacherId: s.teacher.id,
        statementCount: 1,
        lineCount: part.lines.length,
        includesDraft: part.status === "draft",
        branchCount: s.parts.length,
      },
      request: deps.request,
    });
  }
  const bytes = await renderPayStatementPdf(s, center, labels);
  return ok({ filename: payrollFileName("phieu-luong", s.period.startsOn, s.period.endsOn, "pdf"), contentType: PDF_TYPE, bytes });
}
