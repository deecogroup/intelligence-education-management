import "server-only";
import { and, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { course, enrolment, transfer, transferAmount, type TransferKind, type Tx } from "@/db";
import { auditClosedDiscountRequests } from "@/features/manual-discounts/service";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { getVndRoundingRule } from "@/lib/money/round";
import type { PermissionContext } from "@/lib/permissions/map";
import { readProposalBasis, type TuitionBreakdown } from "./refunds";
import { proposeTransfer, type TransferProposal } from "./transfer-model";

// Slice A transfer contract (issue #122, migrations 0050 and 0053; architecture.md §4 "Migrated:
// refunds, transfers, pauses and follow-up tasks" and "Migrated: transfers as of their date").
// Thin wrappers over the database functions, which are the real control:
// - app_transfer_enrolment() is the only writer of `transfer` and `transfer_amount`; it ends the
//   old enrolment (finished, the day before the date), closes its roster places, creates the new
//   enrolment with its price, and moves the student on a branch transfer;
// - app_transfer_carry_limit() is the most money a transfer dated that day may carry;
// - app_tuition_breakdown() (refunds.ts) gives paid, released and due now.
// Callers pass the transaction from withTenant() with a staff user's context, validate and
// authorise first (can("transfers", "write") at both branches) and map TRANSFER_DB_ERRORS.

/** Constraint names on the transfer function's errors (err.cause.constraint_name). `code` is the SQLSTATE. */
export const TRANSFER_DB_ERRORS = {
  /** 42501: not the owner or a branch manager, or no right at the old or the new branch. */
  role: "transfer_role",
  /** P0002 */
  enrolmentNotFound: "transfer_enrolment_not_found",
  /** 23514 */
  notActive: "transfer_enrolment_not_active",
  /** 23514: same course at the same branch. */
  unchanged: "transfer_unchanged",
  /** 23514 */
  courseNotOffered: "transfer_course_not_offered",
  /** 23514, DETAIL 'paid_vnd=<limit>' (since 0053: the most the transfer date allows). */
  carriedExceedsPaid: "transfer_carried_exceeds_paid",
  /** 23514, DETAIL 'today=YYYY-MM-DD': a date later than today, or before 2000-01-01 (defaults row 134). */
  transferOn: "transfer_on_check",
  /** 23514, DETAIL 'due_vnd=<n>' (empty without an agreed price). */
  releaseExceedsDue: "transfer_release_exceeds_due",
  /** 23514 */
  studentBranch: "transfer_student_branch",
  /** 23514: a branch transfer while the student has other active enrolments at the old branch. */
  otherActive: "transfer_other_active_enrolments",
  /** 23514: no fee at the new branch; the owner gives the price. */
  priceRequired: "transfer_price_required",
  /** 23505: the idempotency key was used for a different transfer. */
  idempotencyMismatch: "transfer_idempotency_mismatch",
  /** 23505: a concurrent call with the same key won; retry to get its result. */
  idempotencyRace: "transfer_tenant_idempotency_key_key",
  /** 23514, 0004/0021: the price rules (list price, fee required, owner-only override). */
  priceListPrice: "enrolment_price_list_price_fee",
  priceFeeRequired: "enrolment_price_fee_required",
  priceOwnerOverride: "enrolment_price_owner_override",
  priceAmount: "enrolment_price_agreed_price_vnd_check",
  /** 23514 */
  sessionsPurchased: "enrolment_sessions_purchased_check",
  sessionsCarried: "transfer_sessions_carried_check",
  amount: "transfer_amount_amount_vnd_check",
  released: "transfer_amount_price_released_vnd_check",
  reason: "transfer_reason_check",
} as const;

/** The date in the DETAIL of `transfer_on_check` ('today=YYYY-MM-DD'), or null. */
export function transferTodayOf(err: unknown): string | null {
  const e = err as { detail?: unknown; cause?: { detail?: unknown } } | null;
  const detail = e?.cause?.detail ?? e?.detail;
  const m = typeof detail === "string" ? /\btoday=(\d{4}-\d{2}-\d{2})\b/.exec(detail) : null;
  return m ? m[1] : null;
}

/**
 * The most money a transfer dated `transferOn` may carry (app_transfer_carry_limit, 0053), or
 * null when the caller cannot read the enrolment's tuition (another branch, HR, teachers).
 */
export async function getTransferCarryLimit(tx: Tx, enrolmentId: string, transferOn: string): Promise<number | null> {
  const [r] = (await tx.execute(sql`select app_transfer_carry_limit(${enrolmentId}::uuid, ${transferOn}::date) as limit_vnd`)) as unknown as { limit_vnd: string | null }[];
  return r?.limit_vnd == null ? null : Number(r.limit_vnd);
}

export type TransferSuggestion = TransferProposal & { transferOn: string };

/**
 * The proposed transfer as of `transferOn` (rows 11, 130, 134), or null when the caller may not
 * see finance figures or the enrolment is not found. The basis is the refund reader
 * (readProposalBasis); the proposal is the refund model fed with the carry limit as "paid".
 */
export async function getTransferProposal(
  tx: Tx,
  ctx: PermissionContext,
  input: { enrolmentId: string; branchId: string; transferOn: string; breakdown: TuitionBreakdown; sessionsReturnedBefore: number },
): Promise<TransferSuggestion | null> {
  const basis = await readProposalBasis(tx, ctx, { enrolmentId: input.enrolmentId, branchId: input.branchId, effectiveOn: input.transferOn });
  if (!basis) return null;
  const limit = await getTransferCarryLimit(tx, input.enrolmentId, input.transferOn);
  if (limit === null) return null;
  const rule = await getVndRoundingRule(tx);
  const proposal = proposeTransfer(
    {
      billingUnit: basis.billingUnit,
      startDate: basis.startDate,
      agreedPriceVnd: input.breakdown.agreedPriceVnd,
      sessionsPurchased: basis.sessionsPurchased,
      periodDays: basis.periodDays,
      pauses: basis.pauses,
      attended: basis.attended,
      expiredCredits: basis.expiredCredits,
      releasedVnd: input.breakdown.releasedVnd,
      sessionsReturnedBefore: input.sessionsReturnedBefore,
      carryLimitVnd: limit,
      transferOn: input.transferOn,
    },
    rule,
  );
  return { ...proposal, transferOn: input.transferOn };
}

export type TransferEnrolmentInput = {
  fromEnrolmentId: string;
  toCourseId: string;
  /** Null = the same branch (a course transfer). */
  toBranchId: string | null;
  /** First day of the new arrangement; today or earlier (tenant calendar). */
  transferOn: string;
  /** First day of the new enrolment; the form requires it on or after `transferOn` (defaults row 135). */
  startDate: string;
  /** Null = the course's default (courses sold by sessions: the course length). */
  sessionsPurchased: number | null;
  /** Null = the course fee at the new branch; any other price is the owner's (enrolment_price_fee_guard). */
  agreedPriceVnd: number | null;
  salespersonUserId: string | null;
  amountCarriedVnd: number;
  priceReleasedVnd: number;
  /** Null for courses sold by months. */
  sessionsCarried: number | null;
  reason: string | null;
  /** ADR 0007: created when the form opens; a repeat returns the first transfer. */
  idempotencyKey: string;
};

export type TransferredEnrolment = {
  transferId: string;
  toEnrolmentId: string;
  kind: TransferKind;
  branchId: string;
  toBranchId: string;
  replayed: boolean;
  /** The old enrolment's balance after the transfer (> 0 still owed, < 0 credit); null without a price. */
  fromBalanceVnd: number | null;
  /** The new enrolment's balance: new price - carried (> 0 to pay, < 0 a credit to refund through #121). */
  toBalanceVnd: number | null;
};

const num = (v: string | null) => (v === null ? null : Number(v));

/**
 * Transfers an enrolment (one database call) and, unless it is a replay, writes `enrolment.transferred`
 * once per branch involved (the old enrolment at the old branch; the new one at the new branch for
 * a branch transfer). A branch transfer also moves the student's lead to the new branch in the
 * same transaction (architecture.md §5, "Branch transfer moves the lead").
 */
export async function transferEnrolment(tx: Tx, input: TransferEnrolmentInput, request?: AuditRequest): Promise<TransferredEnrolment> {
  for (const [name, v] of [
    ["amountCarriedVnd", input.amountCarriedVnd],
    ["priceReleasedVnd", input.priceReleasedVnd],
  ] as const) {
    if (!Number.isSafeInteger(v)) throw new RangeError(`${name} must be a whole number of VND`);
  }
  const [r] = (await tx.execute(
    sql`select * from app_transfer_enrolment(${input.fromEnrolmentId}::uuid, ${input.toCourseId}::uuid, ${input.toBranchId}::uuid,
                                             ${input.transferOn}::date, ${input.startDate}::date, ${input.sessionsPurchased}::integer,
                                             ${input.agreedPriceVnd}::bigint, ${input.salespersonUserId}::uuid,
                                             ${input.amountCarriedVnd}::bigint, ${input.priceReleasedVnd}::bigint,
                                             ${input.sessionsCarried}::integer, ${input.reason}::text, ${input.idempotencyKey}::uuid)`,
  )) as unknown as {
    transfer_id: string;
    to_enrolment_id: string;
    kind: TransferKind;
    branch_id: string;
    to_branch_id: string;
    replayed: boolean;
    from_balance_vnd: string | null;
    to_balance_vnd: string | null;
  }[];
  const out: TransferredEnrolment = {
    transferId: r.transfer_id,
    toEnrolmentId: r.to_enrolment_id,
    kind: r.kind,
    branchId: r.branch_id,
    toBranchId: r.to_branch_id,
    replayed: r.replayed,
    fromBalanceVnd: num(r.from_balance_vnd),
    toBalanceVnd: num(r.to_balance_vnd),
  };
  if (out.replayed) return out;

  // A branch transfer moves the student's lead first so the audit entries can say so.
  const lead: MovedLead = out.kind === "branch" ? await moveLead(tx, input.fromEnrolmentId, out.toBranchId) : { moved: false, unassigned: false };
  const metadata = {
    fromEnrolmentId: input.fromEnrolmentId,
    toEnrolmentId: out.toEnrolmentId,
    kind: out.kind,
    toBranchId: out.toBranchId,
    courseId: input.toCourseId,
    carriedVnd: input.amountCarriedVnd,
    releasedVnd: input.priceReleasedVnd,
    transferOn: input.transferOn,
    carriedCount: input.sessionsCarried,
    ...(out.kind === "branch" ? { enquiryMoved: lead.moved, enquiryUnassigned: lead.unassigned } : {}),
  };
  await writeAudit(tx, { action: "enrolment.transferred", entityType: "enrolment", entityId: input.fromEnrolmentId, branchId: out.branchId, metadata, request });
  if (out.kind === "branch") {
    await writeAudit(tx, { action: "enrolment.transferred", entityType: "enrolment", entityId: out.toEnrolmentId, branchId: out.toBranchId, metadata, request });
  }
  if (lead.unassigned) {
    // As an assignment from the lead screens (#109): the history row and who had it; at the
    // lead's branch, which is now the new one.
    await writeAudit(tx, {
      action: "lead.assigned",
      entityType: "student",
      entityId: lead.studentId,
      branchId: out.toBranchId,
      metadata: { eventId: lead.eventId, fromUserId: lead.fromUserId, toUserId: null, mode: "transfer", memoSet: false },
      request,
    });
  }
  // #489: the transfer (or branch move) ended the old enrolment; the database closed its waiting discount request, audit it.
  await auditClosedDiscountRequests(tx, [input.fromEnrolmentId], request);
  return out;
}

type MovedLead =
  | { moved: boolean; unassigned: false }
  | { moved: true; unassigned: true; studentId: string; eventId: string; fromUserId: string };

/**
 * A lead follows a transferred student (0051: lead_student_branch). The student has been moved by
 * the transfer; here the lead's branch follows, in the same transaction. A salesperson who does
 * not work at the new branch (app_lead_assignee_ok: an active owner, or an active sales user or
 * branch manager of that branch) is removed first (app_lead_assign, which writes the history
 * row), as lead_guard checks lead_assignee again on a branch change. The lead is then unassigned
 * at the new branch, not shared out in turn (defaults row 157); one who works at both keeps it.
 */
async function moveLead(tx: Tx, fromEnrolmentId: string, toBranchId: string): Promise<MovedLead> {
  const rows = (await tx.execute(
    sql`select l.student_id, l.assigned_user_id, l.branch_id
          from lead l join enrolment e on e.tenant_id = l.tenant_id and e.student_id = l.student_id
         where e.id = ${fromEnrolmentId}::uuid`,
  )) as unknown as { student_id: string; assigned_user_id: string | null; branch_id: string }[];
  const lead = rows[0];
  if (!lead || lead.branch_id === toBranchId) return { moved: false, unassigned: false };
  let cleared: { eventId: string; fromUserId: string } | null = null;
  if (lead.assigned_user_id) {
    const [ok] = (await tx.execute(sql`select app_lead_assignee_ok(${lead.assigned_user_id}::uuid, ${toBranchId}::uuid) as ok`)) as unknown as { ok: boolean }[];
    if (!ok?.ok) {
      const [ev] = (await tx.execute(sql`select app_lead_assign(${lead.student_id}::uuid, null::uuid, null::text) as id`)) as unknown as { id: string }[];
      cleared = { eventId: ev.id, fromUserId: lead.assigned_user_id };
    }
  }
  await tx.execute(sql`update lead set branch_id = ${toBranchId}::uuid, version = version + 1 where student_id = ${lead.student_id}::uuid`);
  return cleared ? { moved: true, unassigned: true, studentId: lead.student_id, ...cleared } : { moved: true, unassigned: false };
}

export type TransferLinks = {
  /** This enrolment was transferred away (old branch: every staff role reads `transfer`). */
  out: { transferId: string; toEnrolmentId: string; toBranchId: string; kind: TransferKind; transferOn: string; toCourseName: string | null } | null;
  /** This enrolment was created by a transfer (the `in` row of transfer_amount: tuition roles only). */
  in: { transferId: string; transferOn: string; carriedVnd: number; fromCourseName: string | null; kind: TransferKind } | null;
};

/**
 * The "transferred to / from" lines of an enrolment. At the old branch it reads `transfer`; at the
 * new branch `transfer` is not readable, so the origin comes from the `in` row of
 * transfer_amount (restricted to tuition roles; the `transfer` policy is not widened). Course
 * names are shown only when the other enrolment is readable by the caller.
 */
export async function readTransferLinks(tx: Tx, enrolmentId: string): Promise<TransferLinks> {
  const other = alias(enrolment, "other_enrolment");
  const otherCourse = alias(course, "other_course");
  const [out] = await tx
    .select({
      transferId: transfer.id,
      toEnrolmentId: transfer.toEnrolmentId,
      toBranchId: transfer.toBranchId,
      kind: transfer.kind,
      transferOn: transfer.transferOn,
      toCourseName: otherCourse.name,
    })
    .from(transfer)
    .leftJoin(other, and(eq(other.tenantId, transfer.tenantId), eq(other.id, transfer.toEnrolmentId)))
    .leftJoin(otherCourse, and(eq(otherCourse.tenantId, other.tenantId), eq(otherCourse.id, other.courseId)))
    .where(eq(transfer.fromEnrolmentId, enrolmentId));
  const [inRow] = await tx
    .select({ transferId: transferAmount.transferId, transferOn: transferAmount.transferOn, carriedVnd: transferAmount.amountVnd, kind: transferAmount.kind })
    .from(transferAmount)
    .where(and(eq(transferAmount.enrolmentId, enrolmentId), eq(transferAmount.direction, "in")));
  let from: { fromCourseName: string | null } = { fromCourseName: null };
  if (inRow) {
    const [t] = await tx
      .select({ fromCourseName: otherCourse.name })
      .from(transfer)
      .leftJoin(other, and(eq(other.tenantId, transfer.tenantId), eq(other.id, transfer.fromEnrolmentId)))
      .leftJoin(otherCourse, and(eq(otherCourse.tenantId, other.tenantId), eq(otherCourse.id, other.courseId)))
      .where(eq(transfer.id, inRow.transferId));
    if (t) from = t;
  }
  return { out: out ?? null, in: inRow ? { ...inRow, ...from } : null };
}
