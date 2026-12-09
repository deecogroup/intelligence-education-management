import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import { branch, type PaymentMethod, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { authorize } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeXlsx } from "@/lib/xlsx/write";
import { buildCashReport, type CashReportModel, type CashPause, type CashPaymentGroup, type CashRefundGroup, type CashTransferGroup } from "./cash-model";
import { cashFileName, cashSheets, type CashExportLabels } from "./cash-export";
import { monthBounds } from "./cash-params";

// Cash collected, refunds, transfers and pauses (issue #167). Reads `payment`, `refund`,
// `transfer_amount` and `pause` directly as the caller: row security lets the owner, branch
// managers and accountants of the branch through (pause: those roles only), everyone else gets no
// rows; authorize(read, finance_reports) comes first so a refusal is a 403, never an empty report.

/** Rows in each drill-down list on the page; the export lists more (CASH_EXPORT_DETAIL_MAX). */
export const CASH_DETAIL_PAGE_MAX = 200;
export const CASH_EXPORT_DETAIL_MAX = 5000;

/**
 * `movedAway`: the student is no longer at a branch the caller holds (a branch transfer); code and
 * name are as on the day they left (student_former_branch, 0060) and there is no profile to open.
 */
type StudentRef = { studentId: string; studentCode: string; studentName: string; courseName: string; movedAway: boolean };
export type CashRefundDetail = StudentRef & { id: string; branchId: string; branchName: string; amountVnd: number; paidOn: string; effectiveOn: string; method: PaymentMethod | null; endsEnrolment: boolean };
export type CashTransferDetail = StudentRef & { id: string; branchId: string; branchName: string; direction: "out" | "in"; amountVnd: number; transferOn: string; kind: "course" | "branch" };
export type CashPauseDetail = StudentRef & { id: string; branchId: string; branchName: string; startsOn: string; endsOn: string };

export type CashReport = CashReportModel & {
  from: string;
  to: string;
  zone: string;
  branchIds: string[];
  details: {
    refunds: CashRefundDetail[];
    transfers: CashTransferDetail[];
    pauses: CashPauseDetail[];
    /** A list was cut at the limit (the totals above are never cut). */
    truncated: { refunds: boolean; transfers: boolean; pauses: boolean };
  };
};

const uuidArray = (ids: readonly string[]): SQL =>
  sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::uuid[]`;

type Q = { branchIds: string[]; from: string; to: string };

export async function getCashReport(tx: Tx, ctx: StaffContext, q: Q, detailMax: number = CASH_DETAIL_PAGE_MAX): Promise<CashReport> {
  // The role first, so an empty branch list never turns a refusal into an empty report.
  authorize(ctx, "read", "finance_reports");
  for (const id of q.branchIds) authorize(ctx, "read", "finance_reports", id);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const { startDate, endExclusiveDate, endDate } = monthBounds(q.from, q.to);
  const branchRows = q.branchIds.length ? await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, q.branchIds)) : [];
  const branches = branchRows.sort((a, b) => a.name.localeCompare(b.name, "vi") || (a.id < b.id ? -1 : 1));
  if (branches.length === 0) {
    return { ...buildCashReport({ ...q, branches, payments: [], refunds: [], transfers: [], pauses: [] }), ...q, zone, branchIds: q.branchIds, details: { refunds: [], transfers: [], pauses: [], truncated: { refunds: false, transfers: false, pauses: false } } };
  }
  const ids = uuidArray(branches.map((b) => b.id));
  const tenantId = ctx.tenantId;
  // Month edges are midnights of the tenant's calendar: a payment at 23:30 on the 31st (local) belongs to that month.
  const lo = sql`(${startDate}::date)::timestamp at time zone ${zone}::text`;
  const hi = sql`(${endExclusiveDate}::date)::timestamp at time zone ${zone}::text`;
  const run = async <T>(query: SQL) => (await tx.execute(query)) as unknown as T[];
  // Whose money: the student's own row when it is visible (it is at its current branch only), else
  // the copy kept at the branch the student left (student_former_branch, 0060), read at the money
  // row's own branch. Never joined from a row of another branch (architecture.md §4).
  const studentOf = (m: SQL) => sql`left join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
            left join student_former_branch f on f.tenant_id = ${m}.tenant_id and f.branch_id = ${m}.branch_id and f.student_id = e.student_id`;
  const whoCols = sql`e.student_id as student_id, coalesce(s.student_code, f.student_code, '') as student_code, coalesce(s.full_name, f.full_name, '') as student_name,
                 (s.id is null) as moved_away, c.name as course_name`;

  const [payments, refunds, transfers, pauses, dRefunds, dTransfers, dPauses] = await Promise.all([
    run<{ branch_id: string; month: string; method: PaymentMethod; n: number; amt: string }>(
      sql`select p.branch_id, to_char(p.paid_at at time zone ${zone}::text, 'YYYY-MM') as month, p.method, count(*)::int as n, coalesce(sum(p.amount_vnd), 0)::text as amt
            from payment p
           where p.tenant_id = ${tenantId}::uuid and p.branch_id = any(${ids}) and p.voided_at is null and p.paid_at >= ${lo} and p.paid_at < ${hi}
           group by 1, 2, 3`,
    ),
    run<{ branch_id: string; month: string; n: number; amt: string }>(
      sql`select r.branch_id, to_char(r.paid_at at time zone ${zone}::text, 'YYYY-MM') as month, count(*)::int as n, coalesce(sum(r.amount_vnd), 0)::text as amt
            from refund r
           where r.tenant_id = ${tenantId}::uuid and r.branch_id = any(${ids}) and r.status = 'approved' and r.paid_at >= ${lo} and r.paid_at < ${hi}
           group by 1, 2`,
    ),
    run<{ branch_id: string; month: string; direction: "out" | "in"; n: number; amt: string }>(
      sql`select t.branch_id, to_char(t.transfer_on, 'YYYY-MM') as month, t.direction, count(*)::int as n, coalesce(sum(t.amount_vnd), 0)::text as amt
            from transfer_amount t
           where t.tenant_id = ${tenantId}::uuid and t.branch_id = any(${ids}) and t.transfer_on >= ${startDate}::date and t.transfer_on <= ${endDate}::date
           group by 1, 2, 3`,
    ),
    run<{ branch_id: string; starts_on: string; ends_on: string }>(
      sql`select p.branch_id, p.starts_on::text as starts_on, p.ends_on::text as ends_on
            from pause p
           where p.tenant_id = ${tenantId}::uuid and p.branch_id = any(${ids}) and p.status = 'active' and p.starts_on <= ${endDate}::date and p.ends_on >= ${startDate}::date`,
    ),
    run<{ id: string; branch_id: string; amount_vnd: string; paid_on: string; effective_on: string; method: PaymentMethod | null; ends_enrolment: boolean } & Row>(
      sql`select r.id, r.branch_id, r.amount_vnd, to_char(r.paid_at at time zone ${zone}::text, 'YYYY-MM-DD') as paid_on, r.effective_on::text as effective_on, r.method, r.ends_enrolment,
                 ${whoCols}
            from refund r
            join enrolment e on e.tenant_id = r.tenant_id and e.id = r.enrolment_id
            ${studentOf(sql.raw("r"))}
            join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
           where r.tenant_id = ${tenantId}::uuid and r.branch_id = any(${ids}) and r.status = 'approved' and r.paid_at >= ${lo} and r.paid_at < ${hi}
           order by r.paid_at desc, r.id limit ${detailMax + 1}`,
    ),
    run<{ id: string; branch_id: string; direction: "out" | "in"; amount_vnd: string; transfer_on: string; kind: "course" | "branch" } & Row>(
      sql`select t.id, t.branch_id, t.direction, t.amount_vnd, t.transfer_on::text as transfer_on, t.kind,
                 ${whoCols}
            from transfer_amount t
            join enrolment e on e.tenant_id = t.tenant_id and e.id = t.enrolment_id
            ${studentOf(sql.raw("t"))}
            join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
           where t.tenant_id = ${tenantId}::uuid and t.branch_id = any(${ids}) and t.transfer_on >= ${startDate}::date and t.transfer_on <= ${endDate}::date
           order by t.transfer_on desc, t.id limit ${detailMax + 1}`,
    ),
    run<{ id: string; branch_id: string; starts_on: string; ends_on: string } & Row>(
      sql`select p.id, p.branch_id, p.starts_on::text as starts_on, p.ends_on::text as ends_on,
                 ${whoCols}
            from pause p
            join enrolment e on e.tenant_id = p.tenant_id and e.id = p.enrolment_id
            ${studentOf(sql.raw("p"))}
            join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
           where p.tenant_id = ${tenantId}::uuid and p.branch_id = any(${ids}) and p.status = 'active' and p.starts_on <= ${endDate}::date and p.ends_on >= ${startDate}::date
           order by p.starts_on desc, p.id limit ${detailMax + 1}`,
    ),
  ]);

  const model = buildCashReport({
    from: q.from,
    to: q.to,
    branches,
    payments: payments.map((r): CashPaymentGroup => ({ branchId: r.branch_id, month: r.month, method: r.method, count: r.n, amountVnd: Number(r.amt) })),
    refunds: refunds.map((r): CashRefundGroup => ({ branchId: r.branch_id, month: r.month, count: r.n, amountVnd: Number(r.amt) })),
    transfers: transfers.map((r): CashTransferGroup => ({ branchId: r.branch_id, month: r.month, direction: r.direction, count: r.n, amountVnd: Number(r.amt) })),
    pauses: pauses.map((r): CashPause => ({ branchId: r.branch_id, startsOn: r.starts_on, endsOn: r.ends_on })),
  });
  const name = new Map(branches.map((b) => [b.id, b.name]));
  const who = (r: Row) => ({ studentId: r.student_id, studentCode: r.student_code, studentName: r.student_name, courseName: r.course_name, movedAway: r.moved_away });
  return {
    ...model,
    ...q,
    zone,
    branchIds: q.branchIds,
    details: {
      refunds: dRefunds.slice(0, detailMax).map((r) => ({ id: r.id, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", amountVnd: Number(r.amount_vnd), paidOn: r.paid_on, effectiveOn: r.effective_on, method: r.method, endsEnrolment: r.ends_enrolment, ...who(r) })),
      transfers: dTransfers.slice(0, detailMax).map((r) => ({ id: r.id, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", direction: r.direction, amountVnd: Number(r.amount_vnd), transferOn: r.transfer_on, kind: r.kind, ...who(r) })),
      pauses: dPauses.slice(0, detailMax).map((r) => ({ id: r.id, branchId: r.branch_id, branchName: name.get(r.branch_id) ?? "", startsOn: r.starts_on, endsOn: r.ends_on, ...who(r) })),
      truncated: { refunds: dRefunds.length > detailMax, transfers: dTransfers.length > detailMax, pauses: dPauses.length > detailMax },
    },
  };
}
type Row = { student_id: string; student_code: string; student_name: string; course_name: string; moved_away: boolean };

/**
 * One `finance_report.exported` entry per exported branch (entity = the branch, `branch_id` set) with
 * `report: cash_collected`, the first month (`month`) and the last (`toMonth`). Never amounts or names.
 */
export async function recordCashExport(tx: Tx, report: CashReport, request?: AuditRequest): Promise<void> {
  const branchIds = [...new Set(report.branchIds)];
  const truncated = report.details.truncated.refunds || report.details.truncated.transfers || report.details.truncated.pauses;
  for (const branchId of branchIds) {
    await writeAudit(tx, {
      action: "finance_report.exported",
      entityType: "branch",
      entityId: branchId,
      branchId,
      metadata: {
        report: "cash_collected",
        month: report.from,
        toMonth: report.to,
        rows: report.rows.filter((r) => r.branchId === branchId).length,
        truncated,
        branchCount: branchIds.length,
      },
      request,
    });
  }
}

export type CashFile = { bytes: Uint8Array; fileName: string };

/** Builds the Excel file and writes the audit entries in the same transaction: no file without its entry. */
export async function buildCashFile(tx: Tx, ctx: StaffContext, q: Q, labels: CashExportLabels, request?: AuditRequest, now: Date = new Date()): Promise<CashFile> {
  const report = await getCashReport(tx, ctx, q, CASH_EXPORT_DETAIL_MAX);
  await recordCashExport(tx, report, request);
  const today = todayIn(report.zone, now);
  return { bytes: writeXlsx(cashSheets(report, labels)), fileName: cashFileName(q.from, q.to, today) };
}
