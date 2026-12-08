import "server-only";
import { sql } from "drizzle-orm";
import type { PaymentMethod, TuitionStatus, Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";

// Slice A payment contract (issue #72, migration 0032; issue #83, migration 0036; architecture.md
// §4 "Migrated: payments" and "Migrated: payment schedule editing").
// Thin wrappers over the database functions, which are the real control:
// - app_record_payment() and app_void_payment() are the only writers of payment, receipt,
//   receipt_counter and the commission accrual requests (the app role has SELECT only);
// - app_replace_payment_schedule() is the only writer of payment_schedule (#83);
// - app_tuition_status() and app_payment_schedule_status() return rows only where
//   app_can_read_tuition(branch_id) is true.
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
  /** 23514: the instalment was cancelled (removed by a schedule save). */
  scheduleCancelled: "payment_schedule_cancelled",
  /**
   * 23514 (#83 AC4): an instalment was named but the enrolment's schedule no longer adds up to
   * the current agreed price (or there is no price); staff adjust the schedule first.
   */
  scheduleMismatch: "payment_schedule_mismatch",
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

// ===== Payment schedule (issue #83, migration 0036) ===========================================

/**
 * Constraint names app_replace_payment_schedule() and payment_schedule_guard put on their errors
 * (err.cause.constraint_name; `code` is the SQLSTATE). A malformed tenant setting
 * (payments.schedule_roles, payments.max_instalments) raises 22023 without a constraint name.
 */
export const PAYMENT_SCHEDULE_DB_ERRORS = {
  /** 42501: not a staff user, role not in payments.schedule_roles, or no tuition write right at the branch (403). */
  role: "payment_schedule_role",
  /** 23503: enrolment not found in the caller's branches (404). */
  enrolmentNotFound: "payment_schedule_enrolment_fk",
  /** 23503: a kept instalment id is not a `due` instalment of this enrolment (reload). */
  instalmentNotFound: "payment_schedule_fk",
  /** 22023: instalments not an array of {id?, dueDate, amountVnd}, an invalid date, or an id twice. */
  input: "payment_schedule_input",
  /** 23514: more instalments than payments.max_instalments (default 6). */
  maxInstalments: "payment_schedule_max_instalments",
  /** 23514: an amount not 1 to 999 999 999 999 VND. */
  amount: "payment_schedule_amount_vnd_check",
  /** 23514: a due date outside 2000-01-01..2099-12-31. */
  dueDate: "payment_schedule_due_date_check",
  /** 23514: instalments not in due date order (equal dates are allowed). */
  dueDateOrder: "payment_schedule_due_date_order",
  /** 40001: the schedule changed since `stamp` was read (conflict.stale; reload, do not retry blindly). */
  stale: "payment_schedule_stale",
  /** 23514: the enrolment has no agreed price (imported without one). */
  noPrice: "payment_schedule_no_price",
  /** 23514 (AC2): the amounts do not add up to the agreed price; DETAIL 'agreed_price_vnd=<n> total_vnd=<n>'. */
  sumMismatch: "payment_schedule_sum_mismatch",
  /** 23514 (AC3): an instalment with payments (not voided) was left out. */
  paidRemoved: "payment_schedule_paid_removed",
  /** 23514 (AC3): an instalment's amount was lowered below what was paid on it; DETAIL 'paid_vnd=<n>'. */
  belowPaid: "payment_schedule_below_paid",
} as const;

/**
 * Figures the database puts in the DETAIL of `sumMismatch` and `belowPaid` errors, for the
 * message showing the difference (AC2). Returns an empty object for any other error.
 */
export function paymentScheduleErrorFigures(err: unknown): {
  agreedPriceVnd?: number;
  totalVnd?: number;
  paidVnd?: number;
} {
  const e = err as { detail?: unknown; cause?: { detail?: unknown } } | null;
  const detail = e?.cause?.detail ?? e?.detail;
  if (typeof detail !== "string") return {};
  const out: { agreedPriceVnd?: number; totalVnd?: number; paidVnd?: number } = {};
  const keys = { agreed_price_vnd: "agreedPriceVnd", total_vnd: "totalVnd", paid_vnd: "paidVnd" } as const;
  for (const m of detail.matchAll(/\b(agreed_price_vnd|total_vnd|paid_vnd)=(\d{1,15})\b/g)) {
    out[keys[m[1] as keyof typeof keys]] = Number(m[2]);
  }
  return out;
}

/**
 * Whether an enrolment's schedule adds up to its current agreed price: `matches`, `mismatch`
 * (the price changed since the schedule was saved: AC4, payments against an instalment are
 * refused until it is adjusted), `none` (no instalments yet: propose one instalment of the full
 * price due on the start date, AC1) or `no_price` (no agreed price).
 */
export const PAYMENT_SCHEDULE_MATCHES = ["matches", "mismatch", "none", "no_price"] as const;
export type PaymentScheduleMatch = (typeof PAYMENT_SCHEDULE_MATCHES)[number];

export type PaymentScheduleState = {
  enrolmentId: string;
  branchId: string;
  /** Current agreed price (highest revision); null when unknown (`no_price`). */
  agreedPriceVnd: number | null;
  /** Sum of the `due` instalments. */
  scheduledVnd: number;
  instalmentCount: number;
  match: PaymentScheduleMatch;
  /** Pass back unchanged as `expectedStamp` when saving (optimistic concurrency). */
  stamp: string;
};

type StatusRow = {
  enrolment_id: string;
  branch_id: string;
  agreed_price_vnd: string | null;
  scheduled_vnd: string;
  instalment_count: number;
  status: PaymentScheduleMatch;
  schedule_stamp: string;
};

/**
 * Schedule status of enrolments (at most 1000 ids). Enrolments the context may not read tuition
 * for (teacher, HR, other branches, non-staff actors), and ids that are not UUIDs, are absent.
 */
export async function getPaymentScheduleStatus(tx: Tx, enrolmentIds: readonly string[]): Promise<PaymentScheduleState[]> {
  const ids = enrolmentIds.filter((id) => UUID_RE.test(id));
  if (ids.length === 0) return [];
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const r = (await tx.execute(sql`select * from app_payment_schedule_status(array[${list}]::uuid[])`)) as unknown as StatusRow[];
  return r.map((x) => ({
    enrolmentId: x.enrolment_id,
    branchId: x.branch_id,
    agreedPriceVnd: x.agreed_price_vnd === null ? null : Number(x.agreed_price_vnd),
    scheduledVnd: Number(x.scheduled_vnd),
    instalmentCount: x.instalment_count,
    match: x.status,
    stamp: x.schedule_stamp,
  }));
}

export type ScheduledInstalment = {
  id: string;
  /** 1, 2, ... in due date order. */
  sequence: number;
  /** Calendar date `YYYY-MM-DD` (tenant time zone). */
  dueDate: string;
  amountVnd: number;
  /** Sum of the payments against this instalment that are not voided (may exceed the amount). */
  paidVnd: number;
  paid: "paid" | "partly_paid" | "unpaid";
};

export type PaymentSchedule = PaymentScheduleState & { instalments: ScheduledInstalment[] };

/**
 * An enrolment's current schedule (its `due` instalments in order, each with what was paid), or
 * null when the context may not read the enrolment's tuition (teacher, HR: 403; another branch
 * or tenant: 404; the caller tells them apart with can() first).
 */
export async function getPaymentSchedule(tx: Tx, enrolmentId: string): Promise<PaymentSchedule | null> {
  const [status] = await getPaymentScheduleStatus(tx, [enrolmentId]);
  if (!status) return null;
  const r = (await tx.execute(
    sql`select s.id, s.sequence, s.due_date::text as due_date, s.amount_vnd,
               coalesce(sum(p.amount_vnd) filter (where p.voided_at is null), 0)::bigint as paid_vnd
          from payment_schedule s
          left join payment p on p.tenant_id = s.tenant_id and p.payment_schedule_id = s.id
         where s.tenant_id = app_current_tenant_id() and s.enrolment_id = ${enrolmentId}::uuid and s.status = 'due'
         group by s.id
         order by s.sequence`,
  )) as unknown as { id: string; sequence: number; due_date: string; amount_vnd: string; paid_vnd: string }[];
  return {
    ...status,
    instalments: r.map((x) => {
      const amountVnd = Number(x.amount_vnd);
      const paidVnd = Number(x.paid_vnd);
      return {
        id: x.id,
        sequence: x.sequence,
        dueDate: x.due_date,
        amountVnd,
        paidVnd,
        paid: paidVnd >= amountVnd ? "paid" : paidVnd > 0 ? "partly_paid" : "unpaid",
      };
    }),
  };
}

export type ReplacePaymentScheduleInput = {
  enrolmentId: string;
  /** `stamp` from getPaymentSchedule/getPaymentScheduleStatus when the screen loaded. */
  expectedStamp: string;
  /**
   * The whole schedule in due date order. `id` keeps an existing instalment (and its payments);
   * without it the instalment is new; existing instalments left out are removed.
   */
  instalments: { id?: string | null; dueDate: string; amountVnd: number }[];
};

export type ReplacedPaymentSchedule = {
  enrolmentId: string;
  branchId: string;
  /** The new stamp, for a further save without reloading. */
  stamp: string;
  instalmentCount: number;
  totalVnd: number;
  added: number;
  changed: number;
  removed: number;
};

/**
 * Saves an enrolment's whole payment schedule (app_replace_payment_schedule) and writes the
 * `payment_schedule.changed` audit entry in the same transaction (not when nothing changed).
 * Errors: PAYMENT_SCHEDULE_DB_ERRORS. Callers validate and authorise first (can("tuition",
 * "write")); the database is the real control.
 */
export async function replacePaymentSchedule(
  tx: Tx,
  input: ReplacePaymentScheduleInput,
  request?: AuditRequest,
): Promise<ReplacedPaymentSchedule> {
  for (const i of input.instalments) {
    if (!Number.isSafeInteger(i.amountVnd)) throw new RangeError("amountVnd must be a whole number of VND");
  }
  const items = input.instalments.map((i) => ({ id: i.id ?? null, dueDate: i.dueDate, amountVnd: i.amountVnd }));
  const [r] = (await tx.execute(
    sql`select * from app_replace_payment_schedule(${input.enrolmentId}::uuid, ${input.expectedStamp}, ${JSON.stringify(items)}::jsonb)`,
  )) as unknown as {
    enrolment_id: string;
    branch_id: string;
    schedule_stamp: string;
    instalment_count: number;
    total_vnd: string;
    added: number;
    changed: number;
    removed: number;
  }[];
  const out: ReplacedPaymentSchedule = {
    enrolmentId: r.enrolment_id,
    branchId: r.branch_id,
    stamp: r.schedule_stamp,
    instalmentCount: r.instalment_count,
    totalVnd: Number(r.total_vnd),
    added: r.added,
    changed: r.changed,
    removed: r.removed,
  };
  if (out.added + out.changed + out.removed > 0) {
    await writeAudit(tx, {
      action: "payment_schedule.changed",
      entityType: "enrolment",
      entityId: out.enrolmentId,
      branchId: out.branchId,
      metadata: {
        instalmentCount: out.instalmentCount,
        added: out.added,
        changed: out.changed,
        removed: out.removed,
        totalVnd: out.totalVnd,
      },
      request,
    });
  }
  return out;
}
