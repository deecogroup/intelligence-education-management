// Record a payment against an enrolment (issue #84): the input schema of the save and the pure
// rules the dialog and the service share. No I/O: imported by the client dialog and the service.
//
// - The dialog keeps the amount and the date as typed (`1.500.000`, `1,500,000 đ`, `1500000`;
//   `dd/MM/yyyy`) and parses them with parsePaymentDraft() before saving; the server receives
//   whole VND and an ISO calendar date (ADR 0007) and validates them again with
//   recordPaymentSchema. The database (app_record_payment, migration 0038) is the real control:
//   rights, overpayment, future dates, the note rule, idempotency.
// - AC5: a date after today (tenant time zone) is refused; a date more than
//   payments.backdate_note_days (default 30, defaults row 98) days before today needs a note.
// - AC7: the idempotency key is created once when the dialog opens; a repeat replays.
import { z } from "zod";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";
import { parseDisplayDate } from "@/features/payment-schedules/form";

/**
 * Payment methods offered at the desk (payment_method_check; glossary: Tiền mặt / Chuyển khoản /
 * Thẻ). The database also accepts `other` ("Khác"), which only a payment-history import stores
 * for an unknown method (#87 AC3, migration 0048); a correction form that pre-fills an imported
 * payment must show it.
 */
export const PAYMENT_METHOD_OPTIONS = ["cash", "bank_transfer", "card"] as const;
export type PaymentMethodOption = (typeof PAYMENT_METHOD_OPTIONS)[number];

/** Largest amount of one payment (CHECK amount_vnd < 10^12, migration 0032). */
export const MAX_PAYMENT_AMOUNT_VND = 999_999_999_999;
/** Longest note after trimming (payment_note_check). */
export const PAYMENT_NOTE_MAX = 500;
/** Default of payments.backdate_note_days (defaults row 98). */
export const DEFAULT_BACKDATE_NOTE_DAYS = 30;
/** The database's upper bound for payments.backdate_note_days. */
export const MAX_BACKDATE_NOTE_DAYS = 3650;
/** Default of payments.record_roles (defaults row 45): the tuition roles. */
export const DEFAULT_RECORD_ROLES = ["owner", "branch_manager", "accountant", "sales"] as const;

/** Payment dates the database accepts (payment_paid_at_check: not before 2000). */
const FIRST_DAY = "2000-01-01";

export const recordPaymentSchema = z.strictObject({
  enrolmentId: z.uuid(),
  amountVnd: z.int("payments.invalid_amount").min(1, "payments.invalid_amount").max(MAX_PAYMENT_AMOUNT_VND, "payments.invalid_amount"),
  method: z.enum(PAYMENT_METHOD_OPTIONS, "validation.required"),
  /** Calendar date the money was received, in the tenant's time zone. */
  paidOn: z.iso.date("payments.invalid_date").refine((d) => d >= FIRST_DAY, "payments.invalid_date"),
  note: z.string().max(PAYMENT_NOTE_MAX * 2, "validation.too_long").nullish(),
  /** The user confirmed a payment larger than the balance (AC2). */
  allowOverpayment: z.boolean().optional(),
  /** ADR 0007: created when the dialog opens; a repeat returns the first payment (AC7). */
  idempotencyKey: z.uuid(),
});
export type RecordPaymentRequest = z.input<typeof recordPaymentSchema>;

/** Whole days from calendar date `from` to `to` (`2026-01-01` → `2026-01-31` is 30). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** AC5: a payment dated more than `backdateNoteDays` days before `today` needs a note. */
export function needsNote(paidOn: string, today: string, backdateNoteDays: number): boolean {
  return daysBetween(paidOn, today) > backdateNoteDays;
}

/** Offset of `timeZone` from UTC at an instant, in milliseconds (east positive). */
function offsetAt(instant: number, timeZone: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(instant))
      .map((x) => [x.type, x.value]),
  );
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(instant / 1000) * 1000;
}

/**
 * The first instant of calendar date `date` (`YYYY-MM-DD`) in `timeZone`, as the payment's time
 * (AC5, AC7): the same input always gives the same instant, so a resend replays, and today's
 * start is never in the future. Where the day starts later than midnight (clocks went forward
 * at 00:00) the first existing instant of the day is taken.
 */
export function startOfDayUtc(date: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d);
  let guess = wall - offsetAt(wall, timeZone);
  const second = wall - offsetAt(guess, timeZone);
  if (second !== guess) guess = Math.min(guess, second);
  // Never the previous day: move forward to the day's first hour if needed.
  while (offsetAt(guess, timeZone) + guess < wall) guess += 3600_000;
  return new Date(guess);
}

/**
 * The note as stored: trimmed, blank = none. JavaScript's trim() also strips tabs and line breaks
 * at the ends, where the database's btrim() strips spaces only; the result never has a space at
 * either end, so it always satisfies payment_note_check (slightly stricter, never looser).
 */
export function cleanNote(note: string | null | undefined): string | null {
  const t = (note ?? "").trim();
  return t === "" ? null : t;
}

/** Length of a note in characters (code points), as the database's char_length counts. */
export function noteLength(note: string): number {
  return [...note].length;
}

/** The value of payments.backdate_note_days as the database reads it: a JSON whole number 0 to 3650, else the default.
 * @deprecated Read settings with getTenantSettings() from "@/lib/settings" (ADR 0013); kept for its tests.
 */
export function readBackdateNoteDays(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_BACKDATE_NOTE_DAYS ? value : DEFAULT_BACKDATE_NOTE_DAYS;
}

/** The value of payments.record_roles: a JSON array of role names, else the default.
 * @deprecated Read settings with getTenantSettings() from "@/lib/settings" (ADR 0013); kept for its tests.
 */
export function readRecordRoles(value: unknown): readonly string[] {
  return Array.isArray(value) && value.every((r) => typeof r === "string") ? value : DEFAULT_RECORD_ROLES;
}

/** The dialog's fields as typed. */
export type PaymentDraft = {
  /** Digits with or without thousand separators and `đ`. */
  amount: string;
  method: PaymentMethodOption | "";
  /** `dd/MM/yyyy`. */
  paidOn: string;
  note: string;
};

export type PaymentField = "amount" | "method" | "paidOn" | "note";
export type PaymentFieldError = { code: ErrorCode; meta?: Record<string, string | number> };
export type PaymentFieldErrors = Partial<Record<PaymentField, PaymentFieldError>>;

export type ParsedPaymentDraft =
  | { ok: true; amountVnd: number; method: PaymentMethodOption; paidOn: string; note: string | null }
  | { ok: false; fields: PaymentFieldErrors };

/**
 * The dialog's fields as the save sends them, or what is wrong with each (AC1 amount formats,
 * AC5 future date and note). `today` is the tenant's calendar date.
 */
export function parsePaymentDraft(draft: PaymentDraft, rules: { today: string; backdateNoteDays: number }): ParsedPaymentDraft {
  const fields: PaymentFieldErrors = {};
  const amount = draft.amount.trim() === "" ? null : parseVnd(draft.amount);
  if (draft.amount.trim() === "") fields.amount = { code: "validation.required" };
  else if (amount === null || amount < 1 || amount > MAX_PAYMENT_AMOUNT_VND) fields.amount = { code: "payments.invalid_amount" };

  if (!(PAYMENT_METHOD_OPTIONS as readonly string[]).includes(draft.method)) fields.method = { code: "validation.required" };

  const paidOn = parseDisplayDate(draft.paidOn);
  if (draft.paidOn.trim() === "") fields.paidOn = { code: "validation.required" };
  else if (paidOn === null || paidOn < FIRST_DAY) fields.paidOn = { code: "payments.invalid_date" };
  else if (paidOn > rules.today) fields.paidOn = { code: "payments.date_in_future" };

  const note = cleanNote(draft.note);
  if (note !== null && noteLength(note) > PAYMENT_NOTE_MAX) fields.note = { code: "validation.too_long" };
  else if (note === null && !fields.paidOn && paidOn !== null && needsNote(paidOn, rules.today, rules.backdateNoteDays)) {
    fields.note = { code: "payments.note_required", meta: { days: rules.backdateNoteDays } };
  }

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, amountVnd: amount!, method: draft.method as PaymentMethodOption, paidOn: paidOn!, note };
}

/**
 * What the overpayment confirmation shows (AC2): the balance before the payment and the credit
 * the enrolment will have after it (amount - balance; the balance may already be 0 or negative).
 */
export function overpaymentMeta(amountVnd: number, balanceVnd: number) {
  return { balanceVnd, creditVnd: amountVnd - balanceVnd };
}

/**
 * A new idempotency key (uuid v4) for one opening of the dialog (AC7). crypto.randomUUID needs a
 * secure context; getRandomValues does not.
 */
export function newIdempotencyKey(c: Pick<Crypto, "getRandomValues"> & { randomUUID?: () => string } = globalThis.crypto): string {
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** How the balance after a payment reads (success message, summary). */
export function balanceState(balanceVnd: number | null): "credit" | "settled" | "due" | "no_price" {
  if (balanceVnd === null) return "no_price";
  return balanceVnd < 0 ? "credit" : balanceVnd === 0 ? "settled" : "due";
}

// Void or correct a payment (issue #86). The reason is required and at most VOID_REASON_MAX
// characters (code points) after trimming; the database checks it again (payment_void_reason_check).

/** Longest void or correction reason after trimming (payment_void_reason_check). */
export const VOID_REASON_MAX = 500;

export const voidPaymentSchema = z.strictObject({
  paymentId: z.uuid(),
  reason: z.string().max(VOID_REASON_MAX * 4, "validation.too_long"),
});

export const correctPaymentSchema = z.strictObject({
  paymentId: z.uuid(),
  reason: z.string().max(VOID_REASON_MAX * 4, "validation.too_long"),
  amountVnd: recordPaymentSchema.shape.amountVnd,
  method: recordPaymentSchema.shape.method,
  paidOn: recordPaymentSchema.shape.paidOn,
  note: recordPaymentSchema.shape.note,
  allowOverpayment: z.boolean().optional(),
  /** ADR 0007: created when the dialog opens; a repeat returns the first correction. */
  idempotencyKey: z.uuid(),
});
export type CorrectPaymentRequest = z.input<typeof correctPaymentSchema>;

/** The reason as stored (trimmed), or the field error code: empty is required, over the limit is too long. */
export function parseVoidReason(raw: string): { ok: true; reason: string } | { ok: false; code: "validation.required" | "validation.too_long" } {
  const reason = cleanNote(raw);
  if (reason === null) return { ok: false, code: "validation.required" };
  if (noteLength(reason) > VOID_REASON_MAX) return { ok: false, code: "validation.too_long" };
  return { ok: true, reason };
}

/** Whether the corrected values differ from the original's (the database refuses a correction that changes nothing). */
export function correctionChanged(
  original: { amountVnd: number; method: string; paidOn: string; note: string | null },
  next: { amountVnd: number; method: string; paidOn: string; note: string | null },
): boolean {
  return original.amountVnd !== next.amountVnd || original.method !== next.method || original.paidOn !== next.paidOn || (original.note ?? null) !== (next.note ?? null);
}

/** Payment settings the void rules read (payments.void_roles and payments.void_own_same_day_roles). */
export const DEFAULT_VOID_ROLES = ["owner", "branch_manager", "accountant"] as const;
export const DEFAULT_VOID_OWN_SAME_DAY_ROLES = ["sales"] as const;

/** The value of payments.void_roles / payments.void_own_same_day_roles: a JSON array of role names, else `fallback`.
 * @deprecated Read settings with getTenantSettings() from "@/lib/settings" (ADR 0013); kept for its tests.
 */
export function readRoleList(value: unknown, fallback: readonly string[]): readonly string[] {
  return Array.isArray(value) && value.every((r) => typeof r === "string") ? value : fallback;
}
