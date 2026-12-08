import "server-only";
import { sql } from "drizzle-orm";
import type { PaymentMethod, TuitionStatus, Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";

// Slice A payment contract (issue #72, migration 0032; issue #83, migration 0036; issue #84,
// migration 0038; issue #86, migration 0041; architecture.md §4 "Migrated: payments", "Migrated:
// payment schedule editing", "Migrated: recording payments" and "Migrated: voiding and correcting
// payments").
// Thin wrappers over the database functions, which are the real control:
// - app_record_payment(), app_void_payment() and app_correct_payment() are the only writers of
//   payment, receipt, receipt_counter and the commission accrual requests (the app role has
//   SELECT only);
// - app_enrolment_payments() lists an enrolment's payment lines, voided ones included (#86);
// - app_replace_payment_schedule() is the only writer of payment_schedule (#83);
// - app_tuition_status(), app_payment_schedule_status() and app_payment_allocation() return rows
//   only where app_can_read_tuition(branch_id) is true;
// - payments name no instalment (#84): app_payment_allocation() applies an enrolment's payments to
//   its instalments oldest first at read time, the one definition of "paid per instalment".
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
  /**
   * 42501: role not in payments.void_roles, nor "own payment, same day" (payments.void_own_same_day_roles).
   * Since 0041 also for HR and teachers before the payment is looked up (403, #86 AC5); a tuition
   * role of another branch gets paymentNotFound (404). Voids and corrections.
   */
  voidRole: "payment_void_role",
  /** 23503: enrolment not found in the caller's branches. */
  enrolmentNotFound: "payment_enrolment_fk",
  /**
   * 23514 (#84 AC2): the amount is more than the balance and `allowOverpayment` was not set; DETAIL
   * 'balance_vnd=<n>' (the balance before this payment; see paymentErrorFigures). Ask the user to
   * confirm, then call again with allowOverpayment: true and the same idempotency key.
   */
  overpayment: "payment_overpayment",
  /**
   * 23514 (#84 AC5): paid more than payments.backdate_note_days (default 30) days ago (calendar
   * dates in the tenant's time zone) and no note; DETAIL 'backdate_note_days=<n>'.
   */
  noteRequired: "payment_note_required",
  /** 23514: the note is longer than 500 characters after trimming. */
  note: "payment_note_check",
  /** 23505: the idempotency key was used for a different payment (ADR 0007 idempotency.mismatch). */
  idempotencyMismatch: "payment_idempotency_mismatch",
  /** 23505: a concurrent request with the same key won; retry to get its result. */
  idempotencyRace: "payment_tenant_idempotency_key_key",
  /** 23514: amount not 1 to 999 999 999 999 VND. */
  amount: "payment_amount_vnd_check",
  /** 23514 */
  method: "payment_method_check",
  /** 23514 (#84 AC5): paid_at before 2000 or more than five minutes in the future. */
  paidAtFuture: "payment_paid_at_check",
  /** P0002: payment not visible to the caller (other branch, or no tuition rights). */
  paymentNotFound: "payment_not_found",
  /** 23514: already voided (also: already corrected; a payment is corrected at most once). */
  alreadyVoided: "payment_already_voided",
  /** 23514 (#86 AC2): a correction with the same amount, method, paid date and note as the original. */
  correctionUnchanged: "payment_correction_unchanged",
  /** 23505 (#86): a concurrent correction of the same payment won (backstop; normally alreadyVoided). */
  correctionTaken: "payment_tenant_corrects_payment_key",
  /** 23514: reason empty or longer than 500 characters after trimming. */
  voidReason: "payment_void_reason_check",
  /**
   * 23505: no free receipt number after 1000 attempts (taken numbers are skipped, so this needs
   * a format that keeps rendering existing numbers); the owner changes the receipt number format.
   */
  receiptNumberTaken: "receipt_tenant_receipt_number_key",
} as const;

/**
 * Figures the database puts in the DETAIL of `overpayment` and `noteRequired` errors. Returns an
 * empty object for any other error. The balance may be zero or negative (already paid or in credit).
 */
export function paymentErrorFigures(err: unknown): {
  balanceVnd?: number;
  backdateNoteDays?: number;
} {
  const e = err as { detail?: unknown; cause?: { detail?: unknown } } | null;
  const detail = e?.cause?.detail ?? e?.detail;
  if (typeof detail !== "string") return {};
  const out: { balanceVnd?: number; backdateNoteDays?: number } = {};
  const b = /\bbalance_vnd=(-?\d{1,15})\b/.exec(detail);
  if (b) out.balanceVnd = Number(b[1]);
  const d = /\bbackdate_note_days=(\d{1,4})\b/.exec(detail);
  if (d) out.backdateNoteDays = Number(d[1]);
  return out;
}

/** Largest amount of one payment or instalment (CHECK amount_vnd < 10^12 in migration 0032). */
export const MAX_PAYMENT_VND = 999_999_999_999;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RecordPaymentInput = {
  enrolmentId: string;
  /** Whole VND, 1 to MAX_PAYMENT_VND. */
  amountVnd: number;
  method: PaymentMethod;
  /**
   * When the money was received: not in the future (five minutes of clock skew); more than
   * payments.backdate_note_days days ago needs a note.
   */
  paidAt: Date;
  /** Optional, trimmed by the database, at most 500 characters; blank = none. Never audited. */
  note?: string | null;
  /**
   * The user confirmed a payment larger than the balance (AC2); without it the database refuses
   * one with `payment_overpayment`. Not stored, so it does not affect an idempotent replay.
   */
  allowOverpayment?: boolean;
  /** ADR 0007: created when the form opens; a repeat returns the first payment. */
  idempotencyKey: string;
};

export type RecordedPayment = {
  paymentId: string;
  receiptId: string;
  receiptNumber: string;
  /** True when this was a repeat of an earlier request with the same idempotency key. */
  replayed: boolean;
  /**
   * The enrolment's balance after the payment (agreed price - payments not voided; negative =
   * credit); for a replay, the balance now. Null when the enrolment has no agreed price.
   */
  balanceVnd: number | null;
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
                                         ${input.paidAt.toISOString()}::timestamptz, ${input.note ?? null}::text,
                                         ${input.allowOverpayment === true}::boolean, ${input.idempotencyKey}::uuid)`,
  )) as unknown as {
    payment_id: string;
    receipt_id: string;
    receipt_number: string;
    replayed: boolean;
    branch_id: string;
    balance_vnd: string | null;
  }[];
  const balanceVnd = r.balance_vnd === null ? null : Number(r.balance_vnd);
  if (!r.replayed) {
    await writeAudit(tx, {
      action: "payment.recorded",
      entityType: "payment",
      entityId: r.payment_id,
      branchId: r.branch_id,
      metadata: {
        enrolmentId: input.enrolmentId,
        amountVnd: input.amountVnd,
        method: input.method,
        // Presence only: the note's text stays on the payment row, never in the log.
        annotated: (input.note ?? "").trim() !== "",
        overpaid: balanceVnd !== null && balanceVnd < 0,
      },
      request,
    });
  }
  return {
    paymentId: r.payment_id,
    receiptId: r.receipt_id,
    receiptNumber: r.receipt_number,
    replayed: r.replayed,
    balanceVnd,
  };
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
 * payment: correctPayment) and writes `payment.voided`. The reason stays on the payment row
 * (write-once), which the entry names as its entity; not in the log (free text, #86 AC1).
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
    metadata: {
      enrolmentId: out.enrolmentId,
      amountVnd: out.amountVnd,
      ownSameDay: out.ownSameDay,
    },
    request,
  });
  return out;
}

export type CorrectPaymentInput = {
  /** The payment to replace; it is voided with `reason`. */
  paymentId: string;
  /** Why (required, trimmed, 1-500 characters); stored as the original's void reason. */
  reason: string;
  /** The corrected values (all of them: the form pre-fills the original's). Whole VND. */
  amountVnd: number;
  method: PaymentMethod;
  /**
   * Not in the future. A date different from the original's and more than
   * payments.backdate_note_days days ago needs a note (an unchanged date does not).
   */
  paidAt: Date;
  /** The new payment's note (not carried over from the original). Blank = none. Never audited. */
  note?: string | null;
  /** Confirms an amount above the balance (the balance without the original); not stored. */
  allowOverpayment?: boolean;
  /** ADR 0007: created when the form opens; a repeat returns the first correction. */
  idempotencyKey: string;
};

export type CorrectedPayment = {
  /** The original, now voided. */
  voidedPaymentId: string;
  voidedAmountVnd: number;
  voidedAt: Date;
  /** The payment recorded in its place (payment.corrects_payment_id = voidedPaymentId). */
  paymentId: string;
  receiptId: string;
  /** A new receipt number; the original keeps its receipt, shown voided. */
  receiptNumber: string;
  enrolmentId: string;
  branchId: string;
  replayed: boolean;
  /** Balance after the correction (negative = credit); for a replay, now; null without a price. */
  balanceVnd: number | null;
  /** The void used the "own payment, same day" rule (false for a replay). */
  ownSameDay: boolean;
};

/**
 * Corrects a payment (#86 AC2): voids it and records the corrected one on the same enrolment, in
 * one database call, linked to the original, with a new receipt and both commission accrual
 * requests. Writes `payment.voided` (with replacementPaymentId) and `payment.recorded` (with
 * correctsPaymentId) in the same transaction; a replay writes none. Needs both void rights (sales:
 * own payment, same day) and record rights. Errors: PAYMENT_DB_ERRORS (void, record and
 * correction codes; overpayment DETAIL via paymentErrorFigures).
 */
export async function correctPayment(
  tx: Tx,
  input: CorrectPaymentInput,
  request?: AuditRequest,
): Promise<CorrectedPayment> {
  if (!Number.isSafeInteger(input.amountVnd)) {
    throw new RangeError("amountVnd must be a whole number of VND");
  }
  const [r] = (await tx.execute(
    sql`select * from app_correct_payment(${input.paymentId}::uuid, ${input.reason}::text, ${input.amountVnd}::bigint,
                                          ${input.method}, ${input.paidAt.toISOString()}::timestamptz,
                                          ${input.note ?? null}::text, ${input.allowOverpayment === true}::boolean,
                                          ${input.idempotencyKey}::uuid)`,
  )) as unknown as {
    voided_payment_id: string;
    voided_amount_vnd: string;
    voided_at: string;
    payment_id: string;
    receipt_id: string;
    receipt_number: string;
    enrolment_id: string;
    branch_id: string;
    replayed: boolean;
    balance_vnd: string | null;
    own_same_day: boolean;
  }[];
  const out: CorrectedPayment = {
    voidedPaymentId: r.voided_payment_id,
    voidedAmountVnd: Number(r.voided_amount_vnd),
    voidedAt: new Date(r.voided_at),
    paymentId: r.payment_id,
    receiptId: r.receipt_id,
    receiptNumber: r.receipt_number,
    enrolmentId: r.enrolment_id,
    branchId: r.branch_id,
    replayed: r.replayed,
    balanceVnd: r.balance_vnd === null ? null : Number(r.balance_vnd),
    ownSameDay: r.own_same_day,
  };
  if (!out.replayed) {
    await writeAudit(tx, {
      action: "payment.voided",
      entityType: "payment",
      entityId: out.voidedPaymentId,
      branchId: out.branchId,
      metadata: {
        enrolmentId: out.enrolmentId,
        amountVnd: out.voidedAmountVnd,
        ownSameDay: out.ownSameDay,
        replacementPaymentId: out.paymentId,
      },
      request,
    });
    await writeAudit(tx, {
      action: "payment.recorded",
      entityType: "payment",
      entityId: out.paymentId,
      branchId: out.branchId,
      metadata: {
        enrolmentId: out.enrolmentId,
        amountVnd: input.amountVnd,
        method: input.method,
        annotated: (input.note ?? "").trim() !== "",
        overpaid: out.balanceVnd !== null && out.balanceVnd < 0,
        correctsPaymentId: out.voidedPaymentId,
      },
      request,
    });
  }
  return out;
}

/**
 * Constraint names of the payment-history import functions (#87, migration 0048; architecture.md §4
 * "Migrated: payment history import"), for mapping to domain errors. `code` is the SQLSTATE. The
 * errors the check step catches first (amount, note, date, receipt number length) are row errors;
 * the rest are programming errors or 403 / 409.
 */
export const PAYMENT_IMPORT_DB_ERRORS = {
  /** 42501: not signed-in staff, role not in payments.record_roles, or no tuition write at the branch. */
  role: "payment_import_role",
  /** 23514: amount not 1 to 999 999 999 999. */
  amount: "payment_amount_vnd_check",
  /** 23514: note over 500 characters. */
  note: "payment_note_check",
  /** 23514: paid_at before 2000 or more than five minutes ahead. */
  paidAt: "payment_paid_at_check",
  /** 23514: receipt number over 50 characters. */
  externalReceiptNumber: "payment_external_receipt_number_check",
  /** P0002: row not visible; 23514: the row's job is not a payments job committed by this transaction. */
  job: "payment_import_job",
  /** P0002: the import row is not visible. */
  row: "payment_import_row",
  /** 23514: the row is not `valid`, or already has a payment. */
  rowStatus: "payment_import_row_status",
  /** 23503: enrolment not visible (removed or moved since the check): 409, check again. */
  enrolmentNotFound: "payment_enrolment_fk",
  /** 23514: enrolment at another branch than the job. */
  branch: "payment_import_branch",
  /** 23514: method not in PAYMENT_METHODS (map unknown to `other` first). */
  method: "payment_method_check",
} as const;

export type ImportPaymentInput = {
  /** The checked `valid` import_row of a payments job committed by this transaction. */
  importRowId: string;
  enrolmentId: string;
  /** Whole VND, 1 to MAX_PAYMENT_VND. */
  amountVnd: number;
  method: PaymentMethod;
  /** Start of the paid day in the tenant's time zone; 2000 or later, not in the future. */
  paidAt: Date;
  /** Trimmed by the database, at most 500 characters; blank = none. Never audited. */
  note?: string | null;
  /** The receipt number from the file (trimmed, at most 50 characters); kept as is, never a receipt of ours. */
  externalReceiptNumber?: string | null;
};

/**
 * Writes one past payment of a payment-history import (#87): no receipt, no receipt counter, no
 * commission accrual request. One call per file row inside the transaction that set the job
 * committed. Writes no audit entry (the job's import.committed entry is the trail).
 */
export async function importPayment(
  tx: Tx,
  input: ImportPaymentInput,
): Promise<{ paymentId: string; branchId: string }> {
  if (!Number.isSafeInteger(input.amountVnd)) {
    throw new RangeError("amountVnd must be a whole number of VND");
  }
  const [r] = (await tx.execute(
    sql`select * from app_import_payment(${input.importRowId}::uuid, ${input.enrolmentId}::uuid, ${input.amountVnd}::bigint,
                                         ${input.method}, ${input.paidAt.toISOString()}::timestamptz, ${input.note ?? null}::text,
                                         ${input.externalReceiptNumber ?? null}::text)`,
  )) as unknown as { payment_id: string; branch_id: string }[];
  return { paymentId: r.payment_id, branchId: r.branch_id };
}

/**
 * Deletes the payments of an undone payments job (the one DELETE a payment allows) and returns how
 * many it removed. The job must be set `undone` by this transaction first; the caller compares the
 * count with the job's imported rows.
 */
export async function undoImportedPayments(
  tx: Tx,
  jobId: string,
): Promise<number> {
  const [r] = (await tx.execute(
    sql`select app_import_undo_payments(${jobId}::uuid) as n`,
  )) as unknown as { n: number | string }[];
  return Number(r.n);
}

export type PaymentLine = {
  paymentId: string;
  enrolmentId: string;
  branchId: string;
  amountVnd: number;
  method: PaymentMethod;
  paidAt: Date;
  /** Internal note (staff only; never on the receipt). */
  note: string | null;
  createdAt: Date;
  recordedBy: string;
  recordedByName: string | null;
  /** Null for a payment from a payment-history import (#87): it has no receipt of ours. */
  receiptId: string | null;
  receiptNumber: string | null;
  /** The payment-history import that wrote this payment (#87), else null. */
  importJobId: string | null;
  /** The receipt number the branch's own file gave an imported payment (#87 AC4), else null. */
  externalReceiptNumber: string | null;
  /** Set when voided: the line is shown struck through, with voidReason on hover or tap (AC6). */
  voidedAt: Date | null;
  voidedBy: string | null;
  voidedByName: string | null;
  voidReason: string | null;
  /** This payment is a correction of that one. */
  correctsPaymentId: string | null;
  /** This payment was corrected by that one (it is then voided). */
  correctedByPaymentId: string | null;
};

type PaymentLineRow = {
  payment_id: string;
  enrolment_id: string;
  branch_id: string;
  amount_vnd: string;
  method: PaymentMethod;
  paid_at: string;
  note: string | null;
  created_at: string;
  recorded_by: string;
  recorded_by_name: string | null;
  receipt_id: string | null;
  receipt_number: string | null;
  import_job_id: string | null;
  external_receipt_number: string | null;
  voided_at: string | null;
  voided_by: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
  corrects_payment_id: string | null;
  corrected_by_payment_id: string | null;
};

/**
 * The payments of enrolments (at most 1000 ids), voided ones included, by enrolment id, each list
 * ordered by paid date. Enrolments the context may not read tuition for (teacher, HR, other
 * branches, non-staff actors), enrolments without payments and ids that are not UUIDs are absent.
 */
export async function listEnrolmentPayments(
  tx: Tx,
  enrolmentIds: readonly string[],
): Promise<Map<string, PaymentLine[]>> {
  const ids = enrolmentIds.filter((id) => UUID_RE.test(id));
  const out = new Map<string, PaymentLine[]>();
  if (ids.length === 0) return out;
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const r = (await tx.execute(
    sql`select * from app_enrolment_payments(array[${list}]::uuid[])`,
  )) as unknown as PaymentLineRow[];
  const date = (v: string | null) => (v === null ? null : new Date(v));
  for (const x of r) {
    const lines = out.get(x.enrolment_id) ?? [];
    lines.push({
      paymentId: x.payment_id,
      enrolmentId: x.enrolment_id,
      branchId: x.branch_id,
      amountVnd: Number(x.amount_vnd),
      method: x.method,
      paidAt: new Date(x.paid_at),
      note: x.note,
      createdAt: new Date(x.created_at),
      recordedBy: x.recorded_by,
      recordedByName: x.recorded_by_name,
      receiptId: x.receipt_id,
      receiptNumber: x.receipt_number,
      importJobId: x.import_job_id,
      externalReceiptNumber: x.external_receipt_number,
      voidedAt: date(x.voided_at),
      voidedBy: x.voided_by,
      voidedByName: x.voided_by_name,
      voidReason: x.void_reason,
      correctsPaymentId: x.corrects_payment_id,
      correctedByPaymentId: x.corrected_by_payment_id,
    });
    out.set(x.enrolment_id, lines);
  }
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
export async function getTuitionStatus(
  tx: Tx,
  enrolmentIds: readonly string[],
): Promise<EnrolmentTuitionStatus[]> {
  const ids = enrolmentIds.filter((id) => UUID_RE.test(id));
  if (ids.length === 0) return [];
  // One bound parameter per id: no array literal is built from strings.
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const r = (await tx.execute(
    sql`select * from app_tuition_status(array[${list}]::uuid[])`,
  )) as unknown as {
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
    agreedPriceVnd:
      x.agreed_price_vnd === null ? null : Number(x.agreed_price_vnd),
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
  const out: { agreedPriceVnd?: number; totalVnd?: number; paidVnd?: number } =
    {};
  const keys = {
    agreed_price_vnd: "agreedPriceVnd",
    total_vnd: "totalVnd",
    paid_vnd: "paidVnd",
  } as const;
  for (const m of detail.matchAll(
    /\b(agreed_price_vnd|total_vnd|paid_vnd)=(\d{1,15})\b/g,
  )) {
    out[keys[m[1] as keyof typeof keys]] = Number(m[2]);
  }
  return out;
}

/**
 * Whether an enrolment's schedule adds up to its current agreed price: `matches`, `mismatch`
 * (the price changed since the schedule was saved: AC4; staff adjust it, payments are still
 * taken meanwhile since #84), `none` (no instalments yet: propose one instalment of the full
 * price due on the start date, AC1) or `no_price` (no agreed price).
 */
export const PAYMENT_SCHEDULE_MATCHES = [
  "matches",
  "mismatch",
  "none",
  "no_price",
] as const;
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
export async function getPaymentScheduleStatus(
  tx: Tx,
  enrolmentIds: readonly string[],
): Promise<PaymentScheduleState[]> {
  const ids = enrolmentIds.filter((id) => UUID_RE.test(id));
  if (ids.length === 0) return [];
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const r = (await tx.execute(
    sql`select * from app_payment_schedule_status(array[${list}]::uuid[])`,
  )) as unknown as StatusRow[];
  return r.map((x) => ({
    enrolmentId: x.enrolment_id,
    branchId: x.branch_id,
    agreedPriceVnd:
      x.agreed_price_vnd === null ? null : Number(x.agreed_price_vnd),
    scheduledVnd: Number(x.scheduled_vnd),
    instalmentCount: x.instalment_count,
    match: x.status,
    stamp: x.schedule_stamp,
  }));
}

export type InstalmentPaid = "paid" | "partly_paid" | "unpaid";

export type ScheduledInstalment = {
  id: string;
  /** 1, 2, ... in due date order. */
  sequence: number;
  /** Calendar date `YYYY-MM-DD` (tenant time zone). */
  dueDate: string;
  amountVnd: number;
  /**
   * What the enrolment's payments (not voided) cover of this instalment, applied oldest
   * instalment first (app_payment_allocation, #84); 0 to amountVnd, never more.
   */
  paidVnd: number;
  paid: InstalmentPaid;
};

export type PaymentSchedule = PaymentScheduleState & {
  instalments: ScheduledInstalment[];
  /** Sum of the enrolment's payments that are not voided. */
  paidVnd: number;
  /** agreedPriceVnd - paidVnd; negative = credit (overpaid); null without a price. */
  balanceVnd: number | null;
  /** The enrolment's tuition status (app_tuition_status). */
  tuitionStatus: TuitionStatus;
};

type AllocationRow = {
  enrolment_id: string;
  payment_schedule_id: string;
  sequence: number;
  due_date: string;
  amount_vnd: string;
  paid_vnd: string;
  status: InstalmentPaid;
};

/**
 * The `due` instalments of enrolments (at most 1000 ids) with what is paid on each, by the
 * allocation rule (payments applied to the oldest instalment first). Enrolments the context may
 * not read tuition for, enrolments without instalments, and ids that are not UUIDs are absent
 * from the map.
 */
export async function getInstalmentAllocation(
  tx: Tx,
  enrolmentIds: readonly string[],
): Promise<Map<string, ScheduledInstalment[]>> {
  const ids = enrolmentIds.filter((id) => UUID_RE.test(id));
  const out = new Map<string, ScheduledInstalment[]>();
  if (ids.length === 0) return out;
  const list = sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  );
  const r = (await tx.execute(
    sql`select enrolment_id, payment_schedule_id, sequence, due_date::text as due_date, amount_vnd, paid_vnd, status
          from app_payment_allocation(array[${list}]::uuid[])`,
  )) as unknown as AllocationRow[];
  for (const x of r) {
    const rows = out.get(x.enrolment_id) ?? [];
    rows.push({
      id: x.payment_schedule_id,
      sequence: x.sequence,
      dueDate: x.due_date,
      amountVnd: Number(x.amount_vnd),
      paidVnd: Number(x.paid_vnd),
      paid: x.status,
    });
    out.set(x.enrolment_id, rows);
  }
  return out;
}

/**
 * An enrolment's current schedule (its `due` instalments in order, each with what is paid on it
 * by the allocation rule) and its balance, or null when the context may not read the
 * enrolment's tuition (teacher, HR: 403; another branch or tenant: 404; the caller tells them
 * apart with can() first).
 */
export async function getPaymentSchedule(
  tx: Tx,
  enrolmentId: string,
): Promise<PaymentSchedule | null> {
  return (
    (await getPaymentSchedules(tx, [enrolmentId])).get(
      enrolmentId.toLowerCase(),
    ) ?? null
  );
}

/**
 * Schedules of several enrolments (at most 1000 ids) in three queries, by enrolment id. Enrolments
 * the context may not read tuition for are absent, as with getPaymentSchedule.
 */
export async function getPaymentSchedules(
  tx: Tx,
  enrolmentIds: readonly string[],
): Promise<Map<string, PaymentSchedule>> {
  const out = new Map<string, PaymentSchedule>();
  const [statuses, tuitions, allocation] = [
    await getPaymentScheduleStatus(tx, enrolmentIds),
    await getTuitionStatus(tx, enrolmentIds),
    await getInstalmentAllocation(tx, enrolmentIds),
  ];
  const tuitionById = new Map(tuitions.map((t) => [t.enrolmentId, t]));
  for (const status of statuses) {
    const tuition = tuitionById.get(status.enrolmentId);
    if (!tuition) continue;
    out.set(status.enrolmentId, {
      ...status,
      instalments: allocation.get(status.enrolmentId) ?? [],
      paidVnd: tuition.paidVnd,
      balanceVnd: tuition.balanceVnd,
      tuitionStatus: tuition.status,
    });
  }
  return out;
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
    if (!Number.isSafeInteger(i.amountVnd))
      throw new RangeError("amountVnd must be a whole number of VND");
  }
  const items = input.instalments.map((i) => ({
    id: i.id ?? null,
    dueDate: i.dueDate,
    amountVnd: i.amountVnd,
  }));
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
