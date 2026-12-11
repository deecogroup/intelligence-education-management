import "server-only";
import { inArray, sql, type SQL } from "drizzle-orm";
import { branch, type PaymentMethod, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { authorize } from "@/lib/permissions/map";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { writeXlsx } from "@/lib/xlsx/write";
import { buildCashReport, type CashFigures, type CashReportModel, type CashRow, type CashPause, type CashPaymentGroup, type CashRefundGroup, type CashTransferGroup } from "./cash-model";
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

/** Cash collected per course over the range (charts only, never exported); every payment sits on exactly one enrolment, so the amounts add up to the total. */
export type CashCourseGroup = { courseId: string; name: string; amountVnd: number; paymentCount: number };

export type CashReport = CashReportModel & {
  /** One row per course with cash in the range, unordered; the screen ranks them. */
  byCourse: CashCourseGroup[];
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

/** The role and branch checks, the zone and the readable branches of a query: shared by the report and its totals. */
async function cashScope(tx: Tx, ctx: StaffContext, q: Q) {
  // The role first, so an empty branch list never turns a refusal into an empty report.
  authorize(ctx, "read", "finance_reports");
  for (const id of q.branchIds) authorize(ctx, "read", "finance_reports", id);
  const zone = await tenantTimeZone(tx, ctx.tenantId);
  const { startDate, endExclusiveDate, endDate } = monthBounds(q.from, q.to);
  const branchRows = q.branchIds.length ? await tx.select({ id: branch.id, name: branch.name }).from(branch).where(inArray(branch.id, q.branchIds)) : [];
  const branches = branchRows.sort((a, b) => a.name.localeCompare(b.name, "vi") || (a.id < b.id ? -1 : 1));
  const ids = uuidArray(branches.map((b) => b.id));
  const tenantId = ctx.tenantId;
  // Month edges are midnights of the tenant's calendar: a payment at 23:30 on the 31st (local) belongs to that month.
  const lo = sql`(${startDate}::date)::timestamp at time zone ${zone}::text`;
  const hi = sql`(${endExclusiveDate}::date)::timestamp at time zone ${zone}::text`;
  const run = async <T>(query: SQL) => (await tx.execute(query)) as unknown as T[];
  return { zone, branches, ids, tenantId, startDate, endDate, lo, hi, run };
}
type Scope = Awaited<ReturnType<typeof cashScope>>;

/** The grouped aggregates behind the totals: payments, approved refunds, carried amounts and pauses. */
async function cashModel(q: Q, sc: Scope): Promise<CashReportModel> {
  const { zone, branches, ids, tenantId, startDate, endDate, lo, hi, run } = sc;
  if (branches.length === 0) return buildCashReport({ ...q, branches, payments: [], refunds: [], transfers: [], pauses: [] });
  const [payments, refunds, transfers, pauses] = await Promise.all([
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
  ]);

  return buildCashReport({
    from: q.from,
    to: q.to,
    branches,
    payments: payments.map((r): CashPaymentGroup => ({ branchId: r.branch_id, month: r.month, method: r.method, count: r.n, amountVnd: Number(r.amt) })),
    refunds: refunds.map((r): CashRefundGroup => ({ branchId: r.branch_id, month: r.month, count: r.n, amountVnd: Number(r.amt) })),
    transfers: transfers.map((r): CashTransferGroup => ({ branchId: r.branch_id, month: r.month, direction: r.direction, count: r.n, amountVnd: Number(r.amt) })),
    pauses: pauses.map((r): CashPause => ({ branchId: r.branch_id, startsOn: r.starts_on, endsOn: r.ends_on })),
  });
}

export type CashTotals = { from: string; to: string; total: CashFigures };

export type CashMonthsResult = { from: string; to: string; rows: CashRow[]; total: CashFigures };

/**
 * Aggregates only (no lists): the month rows (one per month and branch, plus the combined row per
 * month when there is more than one branch) and the range total. The same role and branch checks as
 * getCashReport, first, and the same model, so the rows equal `getCashReport(...).rows` and a figure
 * is never shown to a caller the report would refuse. One round of grouped queries for any range.
 */
export async function getCashMonths(tx: Tx, ctx: StaffContext, q: Q): Promise<CashMonthsResult> {
  const sc = await cashScope(tx, ctx, q);
  const model = await cashModel(q, sc);
  return { from: q.from, to: q.to, rows: model.rows, total: model.total };
}

/** The totals of a range, for the change against the previous period (a wrapper of getCashMonths). */
export async function getCashTotals(tx: Tx, ctx: StaffContext, q: Q): Promise<CashTotals> {
  const { from, to, total } = await getCashMonths(tx, ctx, q);
  return { from, to, total };
}

export async function getCashReport(tx: Tx, ctx: StaffContext, q: Q, detailMax: number = CASH_DETAIL_PAGE_MAX, withCourses = true): Promise<CashReport> {
  const sc = await cashScope(tx, ctx, q);
  const { zone, branches, ids, tenantId, startDate, endDate, lo, hi, run } = sc;
  const model = await cashModel(q, sc);
  if (branches.length === 0) {
    return { ...model, ...q, byCourse: [], zone, branchIds: q.branchIds, details: { refunds: [], transfers: [], pauses: [], truncated: { refunds: false, transfers: false, pauses: false } } };
  }
  // Whose money: the student's own row when it is visible (it is at its current branch only), else
  // the copy kept at the branch the student left (student_former_branch, 0060), read at the money
  // row's own branch. Never joined from a row of another branch (architecture.md §4).
  const studentOf = (m: SQL) => sql`left join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
            left join student_former_branch f on f.tenant_id = ${m}.tenant_id and f.branch_id = ${m}.branch_id and f.student_id = e.student_id`;
  const whoCols = sql`e.student_id as student_id, coalesce(s.student_code, f.student_code, '') as student_code, coalesce(s.full_name, f.full_name, '') as student_name,
                 (s.id is null) as moved_away, c.name as course_name`;

  const [dRefunds, dTransfers, dPauses, byCourse] = await Promise.all([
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
    // One grouped query for the whole range (no query per course): the same payments as the method split, by course.
    withCourses
      ? run<{ course_id: string; course_name: string; n: number; amt: string }>(
          sql`select c.id as course_id, c.name as course_name, count(*)::int as n, coalesce(sum(p.amount_vnd), 0)::text as amt
            from payment p
            join enrolment e on e.tenant_id = p.tenant_id and e.id = p.enrolment_id
            join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
           where p.tenant_id = ${tenantId}::uuid and p.branch_id = any(${ids}) and p.voided_at is null and p.paid_at >= ${lo} and p.paid_at < ${hi}
           group by c.id, c.name`,
        )
      : Promise.resolve([]),
  ]);

  const name = new Map(branches.map((b) => [b.id, b.name]));
  const who = (r: Row) => ({ studentId: r.student_id, studentCode: r.student_code, studentName: r.student_name, courseName: r.course_name, movedAway: r.moved_away });
  return {
    ...model,
    ...q,
    byCourse: byCourse.map((r): CashCourseGroup => ({ courseId: r.course_id, name: r.course_name, amountVnd: Number(r.amt), paymentCount: r.n })),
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
  const report = await getCashReport(tx, ctx, q, CASH_EXPORT_DETAIL_MAX, false);
  await recordCashExport(tx, report, request);
  const today = todayIn(report.zone, now);
  return { bytes: writeXlsx(cashSheets(report, labels)), fileName: cashFileName(q.from, q.to, today) };
}
