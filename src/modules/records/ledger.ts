import "server-only";
import { sql, type SQL } from "drizzle-orm";
import type { EnrolmentStatus, TuitionStatus, Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import {
  encodeTuitionLedgerCursor,
  TUITION_LEDGER_EXPORT_MAX,
  TUITION_LEDGER_MAX_PAGE,
  TUITION_LEDGER_PAGE_SIZE,
  type TuitionLedgerCursor,
  type TuitionLedgerFilter,
} from "./ledger-params";

// Slice A tuition ledger contract (issue #89, migration 0044; architecture.md §4 "Migrated:
// tuition ledger"). Thin wrappers over SECURITY INVOKER database functions, which are the real
// control: app_tuition_ledger() and app_tuition_ledger_totals() return rows only where
// app_can_read_tuition(branch) is true (owner, branch manager, accountant, sales of the branch);
// HR, teacher, portal, anonymous and system contexts get zero rows and zero totals. Callers are
// entry points that ran requireStaff() and can("tuition", "read") (403 for HR and teachers, AC6),
// resolved the branches with the switcher scope (AC5) and validated the filter with
// tuitionLedgerFilterSchema; they pass the transaction from withTenant().
// Agreed price, paid, balance and status follow app_tuition_status (0032); the next due date
// follows app_payment_allocation (0038); overdue (#257, 0073) follows app_tuition_overdue_rows, and
// the status filter value `overdue` the stored overdue state kept equal to it. No rule is restated
// here or in the ledger SQL.

/**
 * Constraint names the ledger functions put on their 22023 errors (err.cause.constraint_name).
 * All are programming errors once input went through tuitionLedgerFilterSchema (400 otherwise).
 */
export const TUITION_LEDGER_DB_ERRORS = {
  /** Unknown status, a null branch id, more than 1000 branches, or dueFrom after dueTo. */
  filter: "tuition_ledger_filter",
  /** p_limit outside 1..TUITION_LEDGER_EXPORT_MAX. */
  limit: "tuition_ledger_limit",
  /** A cursor without all three keys. */
  cursor: "tuition_ledger_cursor",
} as const;

/** One ledger row = one enrolment (AC1). Amounts are whole VND. */
export type TuitionLedgerRow = {
  enrolmentId: string;
  enrolmentStatus: EnrolmentStatus;
  /** Calendar date `YYYY-MM-DD`. */
  startDate: string;
  studentId: string;
  /** Null only when the student is not visible to the caller (moved to a branch outside their list). */
  studentCode: string | null;
  studentName: string | null;
  courseId: string;
  courseName: string | null;
  branchId: string;
  branchName: string | null;
  salespersonId: string | null;
  salespersonName: string | null;
  /** Current agreed price (highest revision); null = `no_price`. */
  agreedPriceVnd: number | null;
  /** Sum of payments not voided. */
  paidVnd: number;
  /** agreed - paid; negative = credit (overpaid); null without a price. */
  balanceVnd: number | null;
  status: TuitionStatus;
  /**
   * Due date (`YYYY-MM-DD`) of the first instalment not fully paid by the allocation rule
   * (payments applied oldest first), or null: no schedule, schedule fully paid, or no price.
   */
  nextDueDate: string | null;
  /** What is still open on that instalment (amount - allocated); null with nextDueDate. */
  nextDueVnd: number | null;
  /**
   * Overdue today (#257, app_tuition_overdue_rows): the open amount of the overdue instalments,
   * or null when nothing is overdue (also for enrolments that are not active).
   */
  overdueVnd: number | null;
  /** Due date (`YYYY-MM-DD`) of the oldest overdue instalment; null when nothing is overdue. */
  overdueSince: string | null;
};

export type TuitionLedgerPage = {
  items: TuitionLedgerRow[];
  nextCursor: string | null;
};

/** Totals of the filtered set (AC2). balanceVnd = outstandingVnd - creditVnd. */
export type TuitionLedgerTotals = {
  rowCount: number;
  /** Rows with an agreed price (rowCount - pricedCount rows are `no_price`). */
  pricedCount: number;
  /** Sum of agreed prices: the "due" total (no_price rows add 0). */
  agreedPriceVnd: number;
  paidVnd: number;
  /** Net sum of balances (credits subtract). */
  balanceVnd: number;
  /** Sum of positive balances: what families still owe. */
  outstandingVnd: number;
  /** Sum of credits, as a positive amount. */
  creditVnd: number;
};

type LedgerDbRow = {
  enrolment_id: string;
  enrolment_status: EnrolmentStatus;
  start_date: string;
  student_id: string;
  student_code: string | null;
  student_name: string | null;
  sort_name: string;
  course_id: string;
  course_name: string | null;
  branch_id: string;
  branch_name: string | null;
  salesperson_id: string | null;
  salesperson_name: string | null;
  agreed_price_vnd: string | null;
  paid_vnd: string;
  balance_vnd: string | null;
  status: TuitionStatus;
  next_due_date: string | null;
  next_due_vnd: string | null;
  overdue_vnd: string | null;
  overdue_since: string | null;
};

const num = (v: string | null) => (v === null ? null : Number(v));

const array = (
  values: readonly string[] | null | undefined,
  type: "uuid" | "text",
): SQL => {
  if (values === null || values === undefined)
    return type === "uuid" ? sql`null::uuid[]` : sql`null::text[]`;
  // One bound parameter per element: no array literal is built from strings.
  const list = sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
  return type === "uuid"
    ? sql`array[${list}]::uuid[]`
    : sql`array[${list}]::text[]`;
};

const filterArgs = (f: TuitionLedgerFilter): SQL =>
  sql`${array(f.branchIds, "uuid")}, ${array(f.statuses, "text")}, ${array(f.enrolmentStatuses, "text")},
      ${f.courseId ?? null}::uuid, ${f.salespersonId ?? null}::uuid,
      ${f.dueFrom ?? null}::date, ${f.dueTo ?? null}::date`;

async function ledgerRows(
  tx: Tx,
  f: TuitionLedgerFilter,
  cursor: TuitionLedgerCursor | null,
  limit: number,
): Promise<LedgerDbRow[]> {
  return (await tx.execute(
    sql`select enrolment_id, enrolment_status, start_date::text as start_date, student_id, student_code,
               student_name, sort_name, course_id, course_name, branch_id, branch_name, salesperson_id,
               salesperson_name, agreed_price_vnd, paid_vnd, balance_vnd, status,
               next_due_date::text as next_due_date, next_due_vnd,
               overdue_vnd, overdue_since::text as overdue_since
          from app_tuition_ledger(${filterArgs(f)},
                                  ${cursor?.sortName ?? null}::text, ${cursor?.studentId ?? null}::uuid,
                                  ${cursor?.enrolmentId ?? null}::uuid, ${limit}::integer)`,
  )) as unknown as LedgerDbRow[];
}

const toRow = (r: LedgerDbRow): TuitionLedgerRow => ({
  enrolmentId: r.enrolment_id,
  enrolmentStatus: r.enrolment_status,
  startDate: r.start_date,
  studentId: r.student_id,
  studentCode: r.student_code,
  studentName: r.student_name,
  courseId: r.course_id,
  courseName: r.course_name,
  branchId: r.branch_id,
  branchName: r.branch_name,
  salespersonId: r.salesperson_id,
  salespersonName: r.salesperson_name,
  agreedPriceVnd: num(r.agreed_price_vnd),
  paidVnd: Number(r.paid_vnd),
  balanceVnd: num(r.balance_vnd),
  status: r.status,
  nextDueDate: r.next_due_date,
  nextDueVnd: num(r.next_due_vnd),
  overdueVnd: num(r.overdue_vnd),
  overdueSince: r.overdue_since,
});

/**
 * One page of the ledger, ordered by student name (accent- and case-insensitive), then student,
 * then enrolment (keyset, ADR 0007). `pageSize` 1 to TUITION_LEDGER_MAX_PAGE (default 50).
 * An empty `branchIds` returns no rows without a query.
 */
export async function listTuitionLedger(
  tx: Tx,
  filter: TuitionLedgerFilter,
  cursor: TuitionLedgerCursor | null = null,
  pageSize: number = TUITION_LEDGER_PAGE_SIZE,
): Promise<TuitionLedgerPage> {
  if (
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > TUITION_LEDGER_MAX_PAGE
  ) {
    throw new RangeError(`pageSize must be 1 to ${TUITION_LEDGER_MAX_PAGE}`);
  }
  if (filter.branchIds.length === 0) return { items: [], nextCursor: null };
  const rows = await ledgerRows(tx, filter, cursor, pageSize + 1);
  const more = rows.length > pageSize;
  const page = more ? rows.slice(0, pageSize) : rows;
  const last = page.at(-1);
  return {
    items: page.map(toRow),
    nextCursor:
      more && last
        ? encodeTuitionLedgerCursor({
            sortName: last.sort_name,
            studentId: last.student_id,
            enrolmentId: last.enrolment_id,
          })
        : null,
  };
}

const ZERO_TOTALS: TuitionLedgerTotals = {
  rowCount: 0,
  pricedCount: 0,
  agreedPriceVnd: 0,
  paidVnd: 0,
  balanceVnd: 0,
  outstandingVnd: 0,
  creditVnd: 0,
};

/** Totals of the whole filtered set, whatever page is shown (AC2). */
export async function tuitionLedgerTotals(
  tx: Tx,
  filter: TuitionLedgerFilter,
): Promise<TuitionLedgerTotals> {
  if (filter.branchIds.length === 0) return { ...ZERO_TOTALS };
  const [t] = (await tx.execute(
    sql`select * from app_tuition_ledger_totals(${filterArgs(filter)})`,
  )) as unknown as {
    row_count: string;
    priced_count: string;
    agreed_price_vnd: string;
    paid_vnd: string;
    balance_vnd: string;
    outstanding_vnd: string;
    credit_vnd: string;
  }[];
  return {
    rowCount: Number(t.row_count),
    pricedCount: Number(t.priced_count),
    agreedPriceVnd: Number(t.agreed_price_vnd),
    paidVnd: Number(t.paid_vnd),
    balanceVnd: Number(t.balance_vnd),
    outstandingVnd: Number(t.outstanding_vnd),
    creditVnd: Number(t.credit_vnd),
  };
}

export type TuitionLedgerExport = {
  /** The first TUITION_LEDGER_EXPORT_MAX rows of the filtered set, in list order. */
  items: TuitionLedgerRow[];
  totals: TuitionLedgerTotals;
  /** The filtered set has more rows than the file holds (totals still cover all of them). */
  truncated: boolean;
};

/**
 * Everything the Excel export needs (AC4): the rows (at most TUITION_LEDGER_EXPORT_MAX) and the
 * totals of the whole filtered set. Then write the file and call recordLedgerExport in the same
 * transaction before returning the bytes.
 */
export async function exportTuitionLedger(
  tx: Tx,
  filter: TuitionLedgerFilter,
): Promise<TuitionLedgerExport> {
  if (filter.branchIds.length === 0)
    return { items: [], totals: { ...ZERO_TOTALS }, truncated: false };
  const totals = await tuitionLedgerTotals(tx, filter);
  const rows = await ledgerRows(tx, filter, null, TUITION_LEDGER_EXPORT_MAX);
  return {
    items: rows.map(toRow),
    totals,
    truncated: totals.rowCount > rows.length,
  };
}

/**
 * Writes `ledger.exported` (AC4): one entry per exported branch, entity = that branch, with
 * `branch_id` set, so the 0034 branch rule decides who reads it. Never an entry without a branch:
 * a tenant-level entry would be readable by a tuition user of any branch and leak another
 * branch's counts. A branch with no row in the file still gets an entry (`rows: 0`), so every
 * export is traceable at each branch it covered. Metadata = the filter (statuses, ids, dates,
 * branch count), the branch's rows in the file and whether the cap cut the file short. Never
 * amounts or names. Restricted as tuition. Call in the transaction that read the rows.
 */
export async function recordLedgerExport(
  tx: Tx,
  filter: TuitionLedgerFilter,
  result: {
    items: readonly Pick<TuitionLedgerRow, "branchId">[];
    truncated: boolean;
  },
  request?: AuditRequest,
): Promise<void> {
  const branchIds = [...new Set(filter.branchIds)];
  const perBranch = new Map<string, number>(branchIds.map((b) => [b, 0]));
  for (const item of result.items) {
    const n = perBranch.get(item.branchId);
    if (n === undefined)
      throw new Error(
        "recordLedgerExport: a row outside the exported branches",
      );
    perBranch.set(item.branchId, n + 1);
  }
  for (const [branchId, rows] of perBranch) {
    await writeAudit(tx, {
      action: "ledger.exported",
      entityType: "branch",
      entityId: branchId,
      branchId,
      metadata: {
        rows,
        truncated: result.truncated,
        branchCount: branchIds.length,
        tuitionStatuses: filter.statuses ?? undefined,
        enrolmentStatuses: filter.enrolmentStatuses ?? undefined,
        courseId: filter.courseId ?? undefined,
        salespersonId: filter.salespersonId ?? undefined,
        dueFrom: filter.dueFrom ?? undefined,
        dueTo: filter.dueTo ?? undefined,
      },
      request,
    });
  }
}
