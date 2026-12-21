import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { appUser, refund, type PaymentMethod, type RefundStatus, type Tx } from "@/db";
import { auditClosedDiscountRequests } from "@/features/manual-discounts/service";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { getVndRoundingRule } from "@/lib/money/round";
import { can, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";
import { pausesForMoneyRules } from "./pause-model";
import { dayNumber } from "./earned-tuition-model";
import { proposeRefund, type RefundProposal } from "./refund-model";

// Slice A refund contract (issue #121, migration 0050; architecture.md §4 "Migrated: refunds,
// transfers, pauses and follow-up tasks"). Thin wrappers over the database functions, which are
// the real control:
// - app_request_refund() and app_decide_refund() are the only writers of `refund` (the app role
//   has SELECT only, restricted to the tuition roles); an approval ends the enrolment, closes its
//   roster places and queues the `refund_recorded` commission request, all inside the database;
// - app_tuition_breakdown() is the one reader of paid, released and due (the money rule);
// - app_earned_tuition_inputs() (owner, branch manager, accountant) gives sessions used.
// Callers pass the transaction from withTenant() with a staff user's context, validate and
// authorise first (can("tuition", "write")), and map the constraint names in REFUND_DB_ERRORS.

/** Constraint names on the refund functions' errors (err.cause.constraint_name). `code` is the SQLSTATE. */
export const REFUND_DB_ERRORS = {
  /** 42501: not a signed-in tuition role, or no tuition write right at the enrolment's branch. */
  requestRole: "refund_request_role",
  /** 42501: role not in refunds.approve_roles (approval required) or refunds.record_roles (not required), or no branch right. */
  decideRole: "refund_decide_role",
  /** 42501: the requester approving while approval is required and refunds.allow_self_approval is off. */
  selfApproval: "refund_self_approval",
  /** 23503: enrolment not found in the caller's branches. (Also raised by deleting roster places that have attendance.) */
  enrolmentNotFound: "refund_enrolment_fk",
  /** P0002: refund not visible to the caller. */
  notFound: "refund_not_found",
  /** 23514: decided already (or concurrently). */
  alreadyDecided: "refund_already_decided",
  /** 23514: a rejection needs a note, or a note is over 500 characters. */
  decisionNote: "refund_decision_note_check",
  /** 23514: no money, no price released and the enrolment not ended. */
  effect: "refund_effect_check",
  /** 23514: reason empty or over 500 characters. */
  reason: "refund_reason_check",
  /** 23514, DETAIL 'paid_vnd=<n>'. */
  amountExceedsPaid: "refund_amount_exceeds_paid",
  /** 23514, DETAIL 'due_vnd=<n>' (empty without an agreed price). */
  releaseExceedsDue: "refund_release_exceeds_due",
  /** 23514: ends an enrolment that is not active. */
  notActive: "refund_enrolment_not_active",
  /** 23514 */
  method: "refund_method_check",
  /** 23514: paid_at before 2000 or in the future. */
  paidAt: "refund_paid_at_check",
  /** 23514: approved without method or date. */
  approvedCheck: "refund_approved_check",
  /** 23514 */
  amount: "refund_amount_vnd_check",
  /** 23514 */
  released: "refund_price_released_vnd_check",
  /** 23514 */
  sessionsReturned: "refund_sessions_returned_check",
  /** 23505: the idempotency key was used for a different refund. */
  idempotencyMismatch: "refund_idempotency_mismatch",
  /** 23505: a concurrent request with the same key won; retry to get its result. */
  idempotencyRace: "refund_tenant_idempotency_key_key",
} as const;

/** Figures the database puts in the DETAIL of the money errors. Empty for any other error. */
export function refundErrorFigures(err: unknown): { paidVnd?: number; dueVnd?: number } {
  const e = err as { detail?: unknown; cause?: { detail?: unknown } } | null;
  const detail = e?.cause?.detail ?? e?.detail;
  if (typeof detail !== "string") return {};
  const out: { paidVnd?: number; dueVnd?: number } = {};
  const p = /\bpaid_vnd=(-?\d{1,15})\b/.exec(detail);
  if (p) out.paidVnd = Number(p[1]);
  const d = /\bdue_vnd=(-?\d{1,15})\b/.exec(detail);
  if (d) out.dueVnd = Number(d[1]);
  return out;
}

/** Largest amount of one refund (CHECK amount_vnd < 10^12). */
export const MAX_REFUND_VND = 999_999_999_999;
/** Most sessions one refund can give back (smallint). */
export const MAX_REFUND_SESSIONS = 32_767;

export type TuitionBreakdown = {
  enrolmentId: string;
  branchId: string;
  agreedPriceVnd: number | null;
  /** Payments not voided (before refunds and transfers). */
  paymentsVnd: number;
  refundedVnd: number;
  carriedOutVnd: number;
  carriedInVnd: number;
  /** Price no longer owed (approved refunds, transfers out). */
  releasedVnd: number;
  /** The money rule: payments - approved refunds - carried out + carried in. */
  paidVnd: number;
  /** Current price - released; null without a price. */
  dueVnd: number | null;
  /** due - paid; negative = credit; null without a price. */
  balanceVnd: number | null;
};

type BreakdownRow = {
  enrolment_id: string;
  branch_id: string;
  agreed_price_vnd: string | null;
  payments_vnd: string;
  refunded_vnd: string;
  carried_out_vnd: string;
  carried_in_vnd: string;
  released_vnd: string;
  paid_vnd: string;
  due_vnd: string | null;
  balance_vnd: string | null;
};

const num = (v: string | null) => (v === null ? null : Number(v));

/**
 * Paid, released, due and balance of enrolments by the money rule (at most 1000 ids). Enrolments
 * the caller may not read tuition for are absent.
 */
export async function getTuitionBreakdown(tx: Tx, enrolmentIds: readonly string[]): Promise<Map<string, TuitionBreakdown>> {
  const out = new Map<string, TuitionBreakdown>();
  if (enrolmentIds.length === 0) return out;
  const list = sql.join(
    enrolmentIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const rows = (await tx.execute(sql`select * from app_tuition_breakdown(array[${list}]::uuid[])`)) as unknown as BreakdownRow[];
  for (const r of rows) {
    out.set(r.enrolment_id, {
      enrolmentId: r.enrolment_id,
      branchId: r.branch_id,
      agreedPriceVnd: num(r.agreed_price_vnd),
      paymentsVnd: Number(r.payments_vnd),
      refundedVnd: Number(r.refunded_vnd),
      carriedOutVnd: Number(r.carried_out_vnd),
      carriedInVnd: Number(r.carried_in_vnd),
      releasedVnd: Number(r.released_vnd),
      paidVnd: Number(r.paid_vnd),
      dueVnd: num(r.due_vnd),
      balanceVnd: num(r.balance_vnd),
    });
  }
  return out;
}

export type RefundLine = {
  id: string;
  enrolmentId: string;
  branchId: string;
  status: RefundStatus;
  amountVnd: number;
  priceReleasedVnd: number;
  sessionsReturned: number | null;
  endsEnrolment: boolean;
  effectiveOn: string;
  reason: string;
  method: PaymentMethod | null;
  paidAt: Date | null;
  requestedBy: string;
  requestedByName: string | null;
  decidedBy: string | null;
  decidedByName: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  createdAt: Date;
};

/**
 * The refunds of an enrolment, newest first, with the names of who asked and who decided.
 * Empty for a caller without tuition rights at the enrolment's branch (row security).
 */
export async function listEnrolmentRefunds(tx: Tx, enrolmentId: string): Promise<RefundLine[]> {
  const requester = alias(appUser, "requester");
  const decider = alias(appUser, "decider");
  const rows = await tx
    .select({
      id: refund.id,
      enrolmentId: refund.enrolmentId,
      branchId: refund.branchId,
      status: refund.status,
      amountVnd: refund.amountVnd,
      priceReleasedVnd: refund.priceReleasedVnd,
      sessionsReturned: refund.sessionsReturned,
      endsEnrolment: refund.endsEnrolment,
      effectiveOn: refund.effectiveOn,
      reason: refund.reason,
      method: refund.method,
      paidAt: refund.paidAt,
      requestedBy: refund.requestedBy,
      requestedByName: requester.fullName,
      decidedBy: refund.decidedBy,
      decidedByName: decider.fullName,
      decidedAt: refund.decidedAt,
      decisionNote: refund.decisionNote,
      createdAt: refund.createdAt,
    })
    .from(refund)
    .leftJoin(requester, and(eq(requester.tenantId, refund.tenantId), eq(requester.id, refund.requestedBy)))
    .leftJoin(decider, and(eq(decider.tenantId, refund.tenantId), eq(decider.id, refund.decidedBy)))
    .where(eq(refund.enrolmentId, enrolmentId))
    .orderBy(desc(refund.createdAt), asc(refund.id));
  return rows;
}

/** One refund as the database holds it, or null when hidden from the caller. */
export async function getRefund(tx: Tx, refundId: string) {
  const [r] = await tx.select().from(refund).where(eq(refund.id, refundId));
  return r ?? null;
}

/** A date after any start date, to read an enrolment that has not started yet. */
const FAR_FUTURE = "2999-12-31";

type InputsRow = {
  billing_unit: "sessions" | "months";
  start_date: string;
  agreed_price_vnd: string | null;
  sessions_purchased: number | null;
  period_days: number | null;
  pauses: { startsOn: string; endsOn: string }[] | null;
  attended_close: number;
  expired_credits_close: number;
};

/** What the earned-tuition reader says about an enrolment as of the day before `effectiveOn`. */
export type RefundBasis = {
  billingUnit: "sessions" | "months";
  startDate: string;
  sessionsPurchased: number | null;
  periodDays: number | null;
  pauses: { startsOn: string; endsOn: string }[];
  attended: number;
  expiredCredits: number;
};

/**
 * The basis of a proposal for an effective date (a refund's or a transfer's): sessions attended
 * and make-up credits expired before the date, the period of a course sold by months and its
 * pauses, from app_earned_tuition_inputs() as of `effectiveOn - 1` (defaults rows 11, 130, 134),
 * with the not-started fallback. Null when the caller may not see finance figures (sales:
 * app_earned_tuition_inputs refuses them) or the enrolment is not found. Shared by
 * getRefundProposal and the transfer proposal (issue #122): one rule, not two.
 */
export async function readProposalBasis(
  tx: Tx,
  ctx: PermissionContext,
  input: { enrolmentId: string; branchId: string; effectiveOn: string },
): Promise<RefundBasis | null> {
  if (!can(ctx, "read", "finance_reports", input.branchId)) return null;
  const asOf = new Date((dayNumber(input.effectiveOn) - 1) * 86_400_000).toISOString().slice(0, 10);
  const read = async (to: string) =>
    (
      (await tx.execute(
        sql`select billing_unit, start_date::text as start_date, agreed_price_vnd, sessions_purchased, period_days, pauses,
                   attended_close, expired_credits_close
              from app_earned_tuition_inputs(array[${input.branchId}]::uuid[], ${to}::date, ${to}::date)
             where enrolment_id = ${input.enrolmentId}::uuid`,
      )) as unknown as InputsRow[]
    )[0];
  let r = await read(asOf);
  if (!r) {
    // The reader leaves out an enrolment that starts after the date (and has no money by then): a
    // refund before the course starts. Nothing has been attended by a date before the start.
    const later = await read(FAR_FUTURE);
    if (later && later.start_date > asOf) r = { ...later, attended_close: 0, expired_credits_close: 0 };
  }
  if (!r) return null;
  // Defaults row 137: with `pauses.extend_month_courses` off, paused days of a month course count as used (no pauses passed).
  const extend = await getTenantSetting(tx, "pauses.extend_month_courses");
  return {
    billingUnit: r.billing_unit,
    startDate: r.start_date,
    sessionsPurchased: r.sessions_purchased,
    periodDays: r.period_days,
    pauses: pausesForMoneyRules(r.billing_unit, r.pauses ?? [], extend),
    attended: r.attended_close,
    expiredCredits: r.expired_credits_close,
  };
}

export type RefundSuggestion = RefundProposal & {
  effectiveOn: string;
};

/**
 * The proposed refund as of `effectiveOn` (defaults rows 11, 33 and 130), or null when the caller
 * may not see finance figures (sales: app_earned_tuition_inputs refuses them; they type the
 * amounts themselves) or the enrolment is not found. `sessionsReturnedBefore` = sessions given
 * back by earlier approved refunds.
 */
export async function getRefundProposal(
  tx: Tx,
  ctx: PermissionContext,
  input: { enrolmentId: string; branchId: string; effectiveOn: string; breakdown: TuitionBreakdown; sessionsReturnedBefore: number },
): Promise<RefundSuggestion | null> {
  const basis = await readProposalBasis(tx, ctx, input);
  if (!basis) return null;
  const rule = await getVndRoundingRule(tx);
  const proposal = proposeRefund(
    {
      billingUnit: basis.billingUnit,
      startDate: basis.startDate,
      agreedPriceVnd: input.breakdown.agreedPriceVnd,
      sessionsPurchased: basis.sessionsPurchased,
      periodDays: basis.periodDays,
      pauses: basis.pauses,
      attended: basis.attended,
      expiredCredits: basis.expiredCredits,
      paidVnd: input.breakdown.paidVnd,
      releasedVnd: input.breakdown.releasedVnd,
      sessionsReturnedBefore: input.sessionsReturnedBefore,
      effectiveOn: input.effectiveOn,
    },
    rule,
  );
  return { ...proposal, effectiveOn: input.effectiveOn };
}

export type RequestRefundInput = {
  enrolmentId: string;
  /** Money paid back, whole VND, 0 to MAX_REFUND_VND. */
  amountVnd: number;
  /** Part of the agreed price no longer owed. */
  priceReleasedVnd: number;
  /** Sessions given back (courses sold by sessions); null for months. */
  sessionsReturned: number | null;
  endsEnrolment: boolean;
  /** First day the refund applies (tenant calendar date). */
  effectiveOn: string;
  /** Free text, trimmed by the database, 1-500 characters. Never audited. */
  reason: string;
  /** Proposed or, with an immediate recording, final. */
  method: PaymentMethod | null;
  paidAt: Date | null;
  /** ADR 0007: created when the form opens; a repeat returns the first request. */
  idempotencyKey: string;
};

export type RequestedRefund = {
  refundId: string;
  branchId: string;
  /** `approved` when it was recorded at once (approval not required, recording role, method and date given). */
  /** `rejected` only on a replay of a request that was rejected since. */
  status: "requested" | "approved" | "rejected";
  replayed: boolean;
  /** The enrolment's balance now; null without a price. */
  balanceVnd: number | null;
};

/**
 * Requests a refund (and records it at once when the center does not require approval and the
 * caller may record). Writes `refund.requested` (and `refund.approved` for an immediate
 * recording); a replay writes none.
 */
export async function requestRefund(tx: Tx, input: RequestRefundInput, request?: AuditRequest): Promise<RequestedRefund> {
  for (const [name, v] of [
    ["amountVnd", input.amountVnd],
    ["priceReleasedVnd", input.priceReleasedVnd],
  ] as const) {
    if (!Number.isSafeInteger(v)) throw new RangeError(`${name} must be a whole number of VND`);
  }
  const [r] = (await tx.execute(
    sql`select * from app_request_refund(${input.enrolmentId}::uuid, ${input.amountVnd}::bigint, ${input.priceReleasedVnd}::bigint,
                                         ${input.sessionsReturned}::integer, ${input.endsEnrolment}::boolean, ${input.effectiveOn}::date,
                                         ${input.reason}::text, ${input.method}::text, ${input.paidAt ? input.paidAt.toISOString() : null}::timestamptz,
                                         ${input.idempotencyKey}::uuid)`,
  )) as unknown as { refund_id: string; branch_id: string; status: "requested" | "approved" | "rejected"; replayed: boolean; balance_vnd: string | null }[];
  const out: RequestedRefund = {
    refundId: r.refund_id,
    branchId: r.branch_id,
    status: r.status,
    replayed: r.replayed,
    balanceVnd: num(r.balance_vnd),
  };
  if (!out.replayed) {
    await writeAudit(tx, {
      action: "refund.requested",
      entityType: "refund",
      entityId: out.refundId,
      branchId: out.branchId,
      metadata: {
        enrolmentId: input.enrolmentId,
        amountVnd: input.amountVnd,
        releasedVnd: input.priceReleasedVnd,
        endsEnrolment: input.endsEnrolment,
        effectiveOn: input.effectiveOn,
        approvedAtOnce: out.status === "approved",
      },
      request,
    });
    if (out.status === "approved" && input.method) {
      await writeAudit(tx, {
        action: "refund.approved",
        entityType: "refund",
        entityId: out.refundId,
        branchId: out.branchId,
        metadata: {
          enrolmentId: input.enrolmentId,
          amountVnd: input.amountVnd,
          releasedVnd: input.priceReleasedVnd,
          endsEnrolment: input.endsEnrolment,
          method: input.method,
        },
        request,
      });
    }
    // #489: a refund recorded at once that ends the enrolment closes its waiting discount request (the database does; this audits it).
    if (out.status === "approved" && input.endsEnrolment) await auditClosedDiscountRequests(tx, [input.enrolmentId], request);
  }
  return out;
}

export type DecideRefundInput = {
  refundId: string;
  approve: boolean;
  /** Approve: defaults to the requested one; required in the end. */
  method?: PaymentMethod | null;
  paidAt?: Date | null;
  /** Approve: optional; reject: required (1-500 characters). */
  note?: string | null;
};

export type DecidedRefund = {
  refundId: string;
  enrolmentId: string;
  branchId: string;
  status: "approved" | "rejected";
  endsEnrolment: boolean;
  /** The enrolment's balance now; null without a price. */
  balanceVnd: number | null;
};

/** Approves (records) or rejects a requested refund and writes `refund.approved` or `refund.rejected`. */
export async function decideRefund(tx: Tx, input: DecideRefundInput, request?: AuditRequest): Promise<DecidedRefund> {
  const [r] = (await tx.execute(
    sql`select * from app_decide_refund(${input.refundId}::uuid, ${input.approve}::boolean, ${input.method ?? null}::text,
                                        ${input.paidAt ? input.paidAt.toISOString() : null}::timestamptz, ${input.note ?? null}::text)`,
  )) as unknown as {
    refund_id: string;
    enrolment_id: string;
    branch_id: string;
    status: "approved" | "rejected";
    ends_enrolment: boolean;
    balance_vnd: string | null;
  }[];
  const out: DecidedRefund = {
    refundId: r.refund_id,
    enrolmentId: r.enrolment_id,
    branchId: r.branch_id,
    status: r.status,
    endsEnrolment: r.ends_enrolment,
    balanceVnd: num(r.balance_vnd),
  };
  const row = await getRefund(tx, out.refundId);
  // AC6: a decision without its audit entry must not commit.
  if (!row) throw new Error("refund not readable after decision; audit entry cannot be written");
  {
    if (out.status === "approved" && row.method) {
      await writeAudit(tx, {
        action: "refund.approved",
        entityType: "refund",
        entityId: out.refundId,
        branchId: out.branchId,
        metadata: {
          enrolmentId: out.enrolmentId,
          amountVnd: row.amountVnd,
          releasedVnd: row.priceReleasedVnd,
          endsEnrolment: out.endsEnrolment,
          method: row.method,
        },
        request,
      });
    } else if (out.status === "rejected") {
      await writeAudit(tx, {
        action: "refund.rejected",
        entityType: "refund",
        entityId: out.refundId,
        branchId: out.branchId,
        metadata: { enrolmentId: out.enrolmentId, amountVnd: row.amountVnd },
        request,
      });
    }
    // #489: the approved refund ended the enrolment; the database closed its waiting discount request, audit it.
    if (out.status === "approved" && out.endsEnrolment) await auditClosedDiscountRequests(tx, [out.enrolmentId], request);
  }
  return out;
}
