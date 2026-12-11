// Refund flow (issue #121): the input schemas of the server actions and the pure rules the form
// and the service share. No I/O: imported by the client dialogs and the service.
//
// The form keeps amounts and dates as typed (`1.500.000`, `dd/MM/yyyy`) and parses them with
// parseRefundDraft(); the server receives whole VND and ISO calendar dates (ADR 0007) and
// validates them again with the schemas below. The database (app_request_refund,
// app_decide_refund, migration 0050) is the real control: rights, the money caps, the approval.
import { z } from "zod";
import { LEAVING_REASONS } from "@/db/schema";
import { parseDisplayDate } from "@/features/payment-schedules/form";
import { cleanNote, noteLength, PAYMENT_METHOD_OPTIONS, type PaymentMethodOption } from "@/features/payments/form";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";

export { newIdempotencyKey } from "@/features/payments/form";

export const REFUND_METHOD_OPTIONS = PAYMENT_METHOD_OPTIONS;
export type RefundMethodOption = PaymentMethodOption;

/** Largest amount of one refund (CHECK amount_vnd < 10^12, migration 0050). */
export const MAX_REFUND_AMOUNT_VND = 999_999_999_999;
/** Largest number of sessions one refund returns (smallint). */
export const MAX_REFUND_SESSIONS_RETURNED = 32_767;
/** Longest reason or decision note after trimming (refund_reason_check, refund_decision_note_check). */
export const REFUND_TEXT_MAX = 500;
const FIRST_DAY = "2000-01-01";

const money = z.int("refunds.invalid_amount").min(0, "refunds.invalid_amount").max(MAX_REFUND_AMOUNT_VND, "refunds.invalid_amount");
const isoDate = z.iso.date("refunds.invalid_date").refine((d) => d >= FIRST_DAY, "refunds.invalid_date");
const method = z.enum(REFUND_METHOD_OPTIONS, "validation.required");

export const requestRefundSchema = z.strictObject({
  enrolmentId: z.uuid(),
  amountVnd: money,
  priceReleasedVnd: money,
  /** Sessions given back (sessions courses); null for months. */
  sessionsReturned: z.int("refunds.invalid_amount").min(0, "refunds.invalid_amount").max(MAX_REFUND_SESSIONS_RETURNED, "refunds.invalid_amount").nullable(),
  endsEnrolment: z.boolean(),
  /** First day the refund applies (tenant calendar). */
  effectiveOn: isoDate,
  reason: z.string().max(REFUND_TEXT_MAX * 4, "validation.too_long"),
  /** Proposed method; required for an immediate recording. */
  method: method.nullish(),
  /** Calendar date the money goes back; not in the future. */
  paidOn: isoDate.nullish(),
  /** ADR 0007: created when the dialog opens; a repeat returns the first request. */
  idempotencyKey: z.uuid(),
});
export type RequestRefundRequest = z.input<typeof requestRefundSchema>;

export const decideRefundSchema = z.strictObject({
  refundId: z.uuid(),
  approve: z.boolean(),
  method: method.nullish(),
  paidOn: isoDate.nullish(),
  note: z.string().max(REFUND_TEXT_MAX * 4, "validation.too_long").nullish(),
});
export type DecideRefundRequest = z.input<typeof decideRefundSchema>;

export const refundProposalSchema = z.strictObject({
  enrolmentId: z.uuid(),
  effectiveOn: isoDate,
});

export const markStudentLeftSchema = z.strictObject({
  studentId: z.uuid(),
  version: z.int().min(1),
  leavingReason: z.enum(LEAVING_REASONS, "validation.required"),
  note: z.string().max(REFUND_TEXT_MAX * 4, "validation.too_long").nullish(),
});
export type MarkStudentLeftRequest = z.input<typeof markStudentLeftSchema>;

/** The form's fields as typed. */
export type RefundDraft = {
  endsEnrolment: boolean;
  /** `dd/MM/yyyy`. */
  effectiveOn: string;
  /** Sessions returned, digits. Ignored for courses sold by months. */
  sessions: string;
  /** Price no longer owed, VND as typed. */
  released: string;
  /** Money paid back, VND as typed. */
  amount: string;
  method: RefundMethodOption | "";
  /** `dd/MM/yyyy`. */
  paidOn: string;
  reason: string;
};

export type RefundField = "effectiveOn" | "sessions" | "released" | "amount" | "method" | "paidOn" | "reason";
export type RefundFieldError = { code: ErrorCode; meta?: Record<string, string | number> };
export type RefundFieldErrors = Partial<Record<RefundField, RefundFieldError>>;

export type ParsedRefundDraft =
  | {
      ok: true;
      endsEnrolment: boolean;
      effectiveOn: string;
      sessionsReturned: number | null;
      priceReleasedVnd: number;
      amountVnd: number;
      method: RefundMethodOption | null;
      paidOn: string | null;
      reason: string;
    }
  | { ok: false; fields: RefundFieldErrors };

/**
 * The dialog's fields as the save sends them, or what is wrong with each. `today` is the tenant's
 * calendar date; `requireMethod` is true when the refund is recorded at once (method and date are
 * then needed); `hasSessions` is true for a course sold by sessions.
 */
export function parseRefundDraft(draft: RefundDraft, rules: { today: string; requireMethod: boolean; hasSessions: boolean }): ParsedRefundDraft {
  const fields: RefundFieldErrors = {};
  const moneyField = (text: string, key: "amount" | "released"): number => {
    if (text.trim() === "") {
      fields[key] = { code: "validation.required" };
      return 0;
    }
    const n = parseVnd(text);
    if (n === null || n > MAX_REFUND_AMOUNT_VND) {
      fields[key] = { code: "refunds.invalid_amount" };
      return 0;
    }
    return n;
  };
  const amountVnd = moneyField(draft.amount, "amount");
  const priceReleasedVnd = moneyField(draft.released, "released");

  let sessionsReturned: number | null = null;
  if (rules.hasSessions) {
    const s = draft.sessions.trim();
    if (s === "") fields.sessions = { code: "validation.required" };
    else if (!/^\d{1,5}$/.test(s) || Number(s) > MAX_REFUND_SESSIONS_RETURNED) fields.sessions = { code: "refunds.invalid_amount" };
    else sessionsReturned = Number(s);
  }

  const effectiveOn = parseDisplayDate(draft.effectiveOn);
  if (draft.effectiveOn.trim() === "") fields.effectiveOn = { code: "validation.required" };
  else if (effectiveOn === null || effectiveOn < FIRST_DAY) fields.effectiveOn = { code: "refunds.invalid_date" };
  else if (effectiveOn > rules.today) fields.effectiveOn = { code: "refunds.effective_in_future" };

  const methodOk = (REFUND_METHOD_OPTIONS as readonly string[]).includes(draft.method);
  if (!methodOk && (rules.requireMethod || draft.paidOn.trim() !== "")) fields.method = { code: "validation.required" };

  let paidOn: string | null = null;
  if (draft.paidOn.trim() === "") {
    if (rules.requireMethod || methodOk) fields.paidOn = { code: "validation.required" };
  } else {
    const d = parseDisplayDate(draft.paidOn);
    if (d === null || d < FIRST_DAY) fields.paidOn = { code: "refunds.invalid_date" };
    else if (d > rules.today) fields.paidOn = { code: "refunds.date_in_future" };
    else paidOn = d;
  }
  if (methodOk && paidOn === null && !fields.paidOn) fields.paidOn = { code: "validation.required" };

  const reason = cleanNote(draft.reason);
  if (reason === null) fields.reason = { code: "refunds.reason_required" };
  else if (noteLength(reason) > REFUND_TEXT_MAX) fields.reason = { code: "validation.too_long" };

  if (!draft.endsEnrolment && amountVnd === 0 && priceReleasedVnd === 0 && !fields.amount && !fields.released) {
    fields.amount = { code: "refunds.no_effect" };
  }

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return {
    ok: true,
    endsEnrolment: draft.endsEnrolment,
    effectiveOn: effectiveOn!,
    sessionsReturned,
    priceReleasedVnd,
    amountVnd,
    method: methodOk ? (draft.method as RefundMethodOption) : null,
    paidOn,
    reason: reason!,
  };
}

/** Whether the amounts the user typed differ from the proposal (the reason then explains the change). */
export function differsFromProposal(parsed: { amountVnd: number; priceReleasedVnd: number }, proposal: { amountVnd: number; releasedVnd: number } | null): boolean {
  return proposal !== null && (parsed.amountVnd !== proposal.amountVnd || parsed.priceReleasedVnd !== proposal.releasedVnd);
}
