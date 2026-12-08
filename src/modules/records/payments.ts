import "server-only";
import { sql } from "drizzle-orm";
import type { PaymentMethod, TuitionStatus, Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";

// Slice A payment contract (issue #72, migration 0032; architecture.md §4 "Migrated: payments").
// Thin wrappers over the database functions, which are the real control:
// - app_record_payment() and app_void_payment() are the only writers of payment, receipt,
//   receipt_counter and the commission accrual requests (the app role has SELECT only);
// - app_tuition_status() returns rows only where app_can_read_tuition(branch_id) is true.
// Callers pass the transaction from withTenant() with a staff user's context, and validate and
// authorise input first (can("tuition", "write") etc.); the database refuses anything else
// with the SQLSTATE and constraint names in PAYMENT_DB_ERRORS. Screens and error copy are
// slice A's (week 3).

/**
 * Constraint names the payment functions put on their errors (err.cause.constraint_name), for
 * mapping to domain error codes. `code` is the SQLSTATE.
 */
export const PAYMENT_DB_ERRORS = {
  /** 42501: role not in payments.record_roles, no tuition write right at the branch, or not a staff user. */
  recordRole: "payment_record_role",
  /** 42501: role not in payments.void_roles, nor "own payment, same day" (payments.void_own_same_day_roles). */
  voidRole: "payment_void_role",
  /** 23503: enrolment not found in the caller's branches. */
  enrolmentNotFound: "payment_enrolment_fk",
  /** 23503: the instalment is not one of the enrolment's. */
  scheduleNotFound: "payment_schedule_fk",
  /** 23514: the instalment was cancelled (replaced by a new plan). */
  scheduleCancelled: "payment_schedule_cancelled",
  /** 23505: the idempotency key was used for a different payment (ADR 0007 idempotency.mismatch). */
  idempotencyMismatch: "payment_idempotency_mismatch",
  /** 23505: a concurrent request with the same key won; retry to get its result. */
  idempotencyRace: "payment_tenant_idempotency_key_key",
  /** 23514: amount not 1 to 999 999 999 999 VND. */
  amount: "payment_amount_vnd_check",
  /** 23514 */
  method: "payment_method_check",
  /** 23514: paid_at before 2000 or more than five minutes in the future. */
  paidAtFuture: "payment_paid_at_check",
  /** P0002: payment not visible to the caller (other branch, or no tuition rights). */
  paymentNotFound: "payment_not_found",
  /** 23514 */
  alreadyVoided: "payment_already_voided",
  /** 23514: reason empty or longer than 500 characters after trimming. */
  voidReason: "payment_void_reason_check",
  /**
   * 23505: no free receipt number after 1000 attempts (taken numbers are skipped, so this needs
   * a format that keeps rendering existing numbers); the owner changes the receipt number format.
   */
  receiptNumberTaken: "receipt_tenant_receipt_number_key",
} as const;

/** Largest amount of one payment or instalment (CHECK amount_vnd < 10^12 in migration 0032). */
export const MAX_PAYMENT_VND = 999_999_999_999;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RecordPaymentInput = {
  enrolmentId: string;
  /** Whole VND, 1 to MAX_PAYMENT_VND. */
  amountVnd: number;
  method: PaymentMethod;
  /** When the money was received (not in the future). */
  paidAt: Date;
  /** The instalment paid, if any (must be one of the enrolment's `due` instalments). */
  paymentScheduleId?: string | null;
  /** ADR 0007: created when the form opens; a repeat returns the first payment. */
  idempotencyKey: string;
};

export type RecordedPayment = {
  paymentId: string;
  receiptId: string;
  receiptNumber: string;
  /** True when this was a repeat of an earlier request with the same idempotency key. */
  replayed: boolean;
};

/**
 * Records a payment with its receipt and a commission accrual request, and writes the
 * `payment.recorded` audit entry (not for a replay). One call per payment, inside the request's
 * single withTenant transaction.
 */
export async function recordPayment(
  tx: Tx,
  input: RecordPaymentInput,
  request?: AuditRequest,
): Promise<RecordedPayment> {
  // A float or an unsafe integer would be rounded or mangled on its way to bigint; refuse it
  // here (the range itself is the database's check, so the error mapping stays in one place).
  if (!Number.isSafeInteger(input.amountVnd)) {
    throw new RangeError("amountVnd must be a whole number of VND");
  }
  const [r] = (await tx.execute(
    sql`select * from app_record_payment(${input.enrolmentId}::uuid, ${input.amountVnd}::bigint, ${input.method},
                                         ${input.paidAt.toISOString()}::timestamptz, ${input.paymentScheduleId ?? null}::uuid,
                                         ${input.idempotencyKey}::uuid)`,
  )) as unknown as {
    payment_id: string;
    receipt_id: string;
    receipt_number: string;
    replayed: boolean;
    branch_id: string;
  }[];
  if (!r.replayed) {
    await writeAudit(tx, {
      action: "payment.recorded",
      entityType: "payment",
      entityId: r.payment_id,
      branchId: r.branch_id,
      metadata: {
        enrolmentId: input.enrolmentId,
        paymentScheduleId: input.paymentScheduleId ?? null,
        amountVnd: input.amountVnd,
        method: input.method,
      },
      request,
    });
  }
  return { paymentId: r.payment_id, receiptId: r.receipt_id, receiptNumber: r.receipt_number, replayed: r.replayed };
}

export type VoidedPayment = {
  paymentId: string;
  enrolmentId: string;
  branchId: string;
  amountVnd: number;
  voidedAt: Date;
  /** Allowed only by the "own payment, same day" rule. */
  ownSameDay: boolean;
};

/**
 * Voids a payment (the only change a payment ever gets; a correction is a void plus a new
 * payment) and writes `payment.voided`. The reason stays on the payment row, not in the log.
 */
export async function voidPayment(
  tx: Tx,
  input: { paymentId: string; reason: string },
  request?: AuditRequest,
): Promise<VoidedPayment> {
  const [r] = (await tx.execute(
    sql`select * from app_void_payment(${input.paymentId}::uuid, ${input.reason})`,
  )) as unknown as {
    payment_id: string;
    enrolment_id: string;
    branch_id: string;
    amount_vnd: string;
    voided_at: string;
    own_same_day: boolean;
  }[];
  const out: VoidedPayment = {
    paymentId: r.payment_id,
    enrolmentId: r.enrolment_id,
    branchId: r.branch_id,
    amountVnd: Number(r.amount_vnd),
    voidedAt: new Date(r.voided_at),
    ownSameDay: r.own_same_day,
  };
  await writeAudit(tx, {
    action: "payment.voided",
    entityType: "payment",
    entityId: out.paymentId,
    branchId: out.branchId,
    metadata: { enrolmentId: out.enrolmentId, amountVnd: out.amountVnd, ownSameDay: out.ownSameDay },
    request,
  });
  return out;
}

export type EnrolmentTuitionStatus = {
  enrolmentId: string;
  branchId: string;
  /** Current agreed price (highest revision); null when unknown (`no_price`). */
  agreedPriceVnd: number | null;
  /** Sum of payments not voided. */
  paidVnd: number;
  /** agreed - paid; negative when overpaid; null when the price is unknown. */
  balanceVnd: number | null;
  status: TuitionStatus;
};

/**
 * Tuition status of enrolments (at most 1000 ids). Enrolments the context may not read tuition
 * for (teacher, HR, other branches, non-staff actors), and ids that are not UUIDs, are simply
 * absent from the result.
 */
export async function getTuitionStatus(tx: Tx, enrolmentIds: readonly string[]): Promise<EnrolmentTuitionStatus[]> {
  const ids = enrolmentIds.filter((id) => UUID_RE.test(id));
  if (ids.length === 0) return [];
  // One bound parameter per id: no array literal is built from strings.
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const r = (await tx.execute(sql`select * from app_tuition_status(array[${list}]::uuid[])`)) as unknown as {
    enrolment_id: string;
    branch_id: string;
    agreed_price_vnd: string | null;
    paid_vnd: string;
    balance_vnd: string | null;
    status: TuitionStatus;
  }[];
  return r.map((x) => ({
    enrolmentId: x.enrolment_id,
    branchId: x.branch_id,
    agreedPriceVnd: x.agreed_price_vnd === null ? null : Number(x.agreed_price_vnd),
    paidVnd: Number(x.paid_vnd),
    balanceVnd: x.balance_vnd === null ? null : Number(x.balance_vnd),
    status: x.status,
  }));
}
