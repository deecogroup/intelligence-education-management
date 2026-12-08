// Record a payment against an enrolment (issue #84, slice A; architecture.md §4 "Migrated:
// recording payments"). Rules:
// - Who (AC6, roles.md "Tuition & payments", permission map `tuition`): owner, branch managers,
//   accountants and sales of the enrolment's branch; HR and teachers are refused (403, audited)
//   before anything is looked up, because the database looks the enrolment up before its role
//   check; an enrolment of another branch or center is `not_found`. The tenant setting
//   payments.record_roles may narrow who records (defaults row 45); the database checks it again.
// - AC1: payments name no instalment; app_payment_allocation() applies them oldest instalment
//   first at read time (shown by the schedule).
// - AC2: more than the balance is refused with `payments.overpayment` (balance and resulting
//   credit as meta) until the user confirms; the dialog then sends the same idempotency key with
//   allowOverpayment. The surplus stays as a negative balance.
// - AC4: recordPayment() writes `payment.recorded`, the receipt and the commission accrual request
//   in the same transaction.
// - AC5: a date after today (tenant time zone) is refused; older than payments.backdate_note_days
//   (default 30) needs a note (checked by the database, after the idempotency lookup). The payment's time is the start of that day in the tenant's time
//   zone, so a repeat with the same input is the same payment (AC7) and never in the future.
// - AC7: the idempotency key from the dialog; a repeat returns the first payment (`replayed`).
import { and, eq, inArray } from "drizzle-orm";
import { enrolment, PAYMENT_SETTINGS, tenant, tenantSetting, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { PAYMENT_DB_ERRORS as E, paymentErrorFigures, recordPayment } from "@/modules/records";
import { cleanNote, noteLength, startOfDayUtc, overpaymentMeta, PAYMENT_NOTE_MAX, readBackdateNoteDays, readRecordRoles, recordPaymentSchema } from "./form";

export type PaymentDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

export type PaymentSettings = {
  recordRoles: readonly string[];
  backdateNoteDays: number;
  timeZone: string;
  /** Today's calendar date in the tenant's time zone. */
  today: string;
};

/** The tenant's payment recording settings (defaults rows 45 and 98) and today's date. */
export async function readPaymentSettings(tx: Tx, tenantId: string, now: Date = new Date()): Promise<PaymentSettings> {
  const rows = await tx
    .select({ key: tenantSetting.key, value: tenantSetting.value })
    .from(tenantSetting)
    .where(and(eq(tenantSetting.tenantId, tenantId), inArray(tenantSetting.key, [PAYMENT_SETTINGS.recordRoles, PAYMENT_SETTINGS.backdateNoteDays])));
  const value = (key: string) => rows.find((r) => r.key === key)?.value;
  const [t] = await tx.select({ timeZone: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  const timeZone = t?.timeZone ?? "Asia/Ho_Chi_Minh";
  return {
    recordRoles: readRecordRoles(value(PAYMENT_SETTINGS.recordRoles)),
    backdateNoteDays: readBackdateNoteDays(value(PAYMENT_SETTINGS.backdateNoteDays)),
    timeZone,
    today: todayIn(timeZone, now),
  };
}

/** Whether the user may record payments at a branch: tuition write there and a recording role. */
export function canRecordPayment(ctx: PermissionContext, branchId: string, settings: Pick<PaymentSettings, "recordRoles">): boolean {
  return can(ctx, "write", "tuition", branchId) && settings.recordRoles.includes(ctx.role);
}

export type PaymentRecorded = {
  paymentId: string;
  /** The receipt (issue #85): the dialog links to /staff/receipts/<receiptId>. */
  receiptId: string;
  receiptNumber: string;
  /** Balance after the payment (negative = credit); null without an agreed price. */
  balanceVnd: number | null;
  /** A repeat of an earlier request with the same key (double click, resend). */
  replayed: boolean;
};

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });

function invalid(error: { issues: { path: PropertyKey[]; message: string }[] }) {
  const fields: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    // The dialog's field names: `amountVnd` is typed as `amount`.
    const key = i.path[0] === "amountVnd" ? "amount" : String(i.path[0] ?? "");
    if (!fields[key] && /^(payments\.[a-z_]+|validation\.[a-z_]+)$/.test(i.message)) fields[key] = i.message as ErrorCode;
  }
  return fail("validation.invalid", { fields });
}

/** Records one payment (AC1-AC7). */
export async function recordEnrolmentPayment(deps: PaymentDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PaymentRecorded>> {
  // AC6: HR and teachers are refused before anything is looked up.
  authorize(ctx, "write", "tuition", null, entity());
  const parsed = recordPaymentSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;
  const enrolmentId = input.enrolmentId.toLowerCase();
  const { tx } = deps;

  // Re-read the enrolment under RLS (another branch or center: not_found), then the branch check.
  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId }).from(enrolment).where(eq(enrolment.id, enrolmentId));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "tuition", e.branchId, entity(e.id));
  const now = deps.now?.() ?? new Date();
  const settings = await readPaymentSettings(tx, ctx.tenantId, now);
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "tuition", branchId: e.branchId, reason: "role", entity: { type: "enrolment", id: e.id } });
  if (!settings.recordRoles.includes(ctx.role)) throw refuse();

  // AC5 before the database, with the same figures it would use.
  if (input.paidOn > settings.today) return fail("validation.invalid", { fields: { paidOn: "payments.date_in_future" } });
  const note = cleanNote(input.note);
  if (note !== null && noteLength(note) > PAYMENT_NOTE_MAX) return fail("validation.invalid", { fields: { note: "validation.too_long" } });
  // The note rule (backdate days) is left to the database: a resend with the same key after
  // midnight must replay the first payment (AC7), and the database looks the key up before it
  // applies the rule. `payments.note_required` comes back from the error below.

  const call = () =>
    tx.transaction((sp) =>
      recordPayment(
        sp,
        {
          enrolmentId: e.id,
          amountVnd: input.amountVnd,
          method: input.method,
          paidAt: startOfDayUtc(input.paidOn, settings.timeZone),
          note,
          allowOverpayment: input.allowOverpayment === true,
          idempotencyKey: input.idempotencyKey.toLowerCase(),
        },
        deps.request,
      ),
    );

  for (let attempt = 0; ; attempt++) {
    try {
      // A savepoint: the database's refusals below answer an error code instead of failing the request.
      const r = await call();
      return ok({ paymentId: r.paymentId, receiptId: r.receiptId, receiptNumber: r.receiptNumber, balanceVnd: r.balanceVnd, replayed: r.replayed });
    } catch (err) {
      const c = pgError(err);
      const figures = paymentErrorFigures(err);
      switch (c.constraint_name) {
        case E.recordRole:
          throw refuse();
        case E.enrolmentNotFound:
          return fail("not_found");
        case E.overpayment:
          return figures.balanceVnd !== undefined
            ? fail("payments.overpayment", { meta: overpaymentMeta(input.amountVnd, figures.balanceVnd) })
            : fail("payments.overpayment_plain");
        case E.noteRequired: {
          const days = figures.backdateNoteDays ?? settings.backdateNoteDays;
          return fail("payments.note_required", { fields: { note: "payments.note_required" }, meta: { days } });
        }
        case E.note:
          return fail("validation.invalid", { fields: { note: "validation.too_long" } });
        case E.paidAtFuture:
          return fail("validation.invalid", { fields: { paidOn: "payments.date_in_future" } });
        case E.amount:
          return fail("validation.invalid", { fields: { amount: "payments.invalid_amount" } });
        case E.method:
          return fail("validation.invalid", { fields: { method: "validation.required" } });
        case E.idempotencyMismatch:
          return fail("idempotency.mismatch");
        case E.idempotencyRace:
          // A concurrent request with the same key won: one retry returns its payment.
          if (attempt === 0) continue;
          return fail("idempotency.mismatch");
        case E.receiptNumberTaken:
          return fail("payments.receipt_number_taken");
      }
      // 42501 without our constraint: no tuition write right at the branch (policies).
      if (c.code === "42501") throw refuse();
      throw err;
    }
  }
}
