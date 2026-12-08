// Transfer flow (issue #122): the input schemas of the server actions and the pure rules the form
// and the service share. No I/O: imported by the client dialog and the service.
//
// The form keeps amounts and dates as typed (`1.500.000`, `dd/MM/yyyy`) and parses them with
// parseTransferDraft(); the server receives whole VND and ISO calendar dates (ADR 0007) and
// validates them again with the schemas below. The database (app_transfer_enrolment, migrations
// 0050 and 0053) is the real control: rights, the carry limit, the price rules.
import { z } from "zod";
import { parseDisplayDate } from "@/features/payment-schedules/form";
import { cleanNote, noteLength } from "@/features/payments/form";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";
import { transferBalances } from "@/modules/records/transfer-balances";

export { newIdempotencyKey } from "@/features/payments/form";

/** Largest amount of one transfer (CHECK amount_vnd < 10^12). */
export const MAX_TRANSFER_VND = 999_999_999_999;
/** Largest number of sessions (smallint). */
export const MAX_TRANSFER_SESSIONS = 32_767;
/** Longest reason after trimming (transfer_reason_check). */
export const TRANSFER_REASON_MAX = 500;
const FIRST_DAY = "2000-01-01";

const money = z.int("transfers.invalid_amount").min(0, "transfers.invalid_amount").max(MAX_TRANSFER_VND, "transfers.invalid_amount");
const isoDate = z.iso.date("transfers.invalid_date").refine((d) => d >= FIRST_DAY, "transfers.invalid_date");
const sessions = (min: number) => z.int("transfers.invalid_amount").min(min, "transfers.invalid_amount").max(MAX_TRANSFER_SESSIONS, "transfers.invalid_amount");

export const transferEnrolmentSchema = z.strictObject({
  enrolmentId: z.uuid(),
  courseId: z.uuid("transfers.course_required"),
  /** The old branch for a course transfer. */
  toBranchId: z.uuid("validation.required"),
  transferOn: isoDate,
  startDate: isoDate,
  /** Sessions of the new enrolment (a course sold by sessions); null = the course length. */
  sessionsPurchased: sessions(1).nullable(),
  /** Owner only; null = the course fee at the new branch. */
  agreedPriceVnd: money.nullable(),
  amountCarriedVnd: money,
  priceReleasedVnd: money,
  /** Sessions carried (the old course sold by sessions); null for months. */
  sessionsCarried: sessions(0).nullable(),
  reason: z.string().max(TRANSFER_REASON_MAX * 4, "validation.too_long").nullish(),
  /** The old enrolment is left owing or in credit and staff confirmed it (defaults row 123). */
  confirmedBalance: z.boolean(),
  /** ADR 0007: created when the form opens; a repeat returns the first transfer. */
  idempotencyKey: z.uuid(),
});
export type TransferEnrolmentRequest = z.input<typeof transferEnrolmentSchema>;

export const transferProposalSchema = z.strictObject({
  enrolmentId: z.uuid(),
  transferOn: isoDate,
});

export const placementClassesSchema = z.strictObject({ enrolmentId: z.uuid() });

/** The form's fields as typed. */
export type TransferDraft = {
  courseId: string;
  toBranchId: string;
  /** `dd/MM/yyyy`. */
  transferOn: string;
  /** `dd/MM/yyyy`. */
  startDate: string;
  /** Sessions of the new enrolment, digits (a new course sold by sessions). */
  sessionsPurchased: string;
  /** New agreed price, VND as typed; empty = the course fee. */
  price: string;
  /** Price no longer owed on the old enrolment, VND as typed. */
  released: string;
  /** Money carried to the new enrolment, VND as typed. */
  carried: string;
  /** Sessions carried, digits (the old course sold by sessions). */
  sessionsCarried: string;
  reason: string;
  confirmBalance: boolean;
};

export type TransferField = "courseId" | "toBranchId" | "transferOn" | "startDate" | "sessionsPurchased" | "price" | "released" | "carried" | "sessionsCarried" | "reason" | "confirm";
export type TransferFieldError = { code: ErrorCode; meta?: Record<string, string | number> };
export type TransferFieldErrors = Partial<Record<TransferField, TransferFieldError>>;

export type TransferRules = {
  /** Today in the tenant's time zone (`YYYY-MM-DD`). */
  today: string;
  /** The old course is sold by sessions (the form asks for sessions carried). */
  oldHasSessions: boolean;
  /** The new course is sold by sessions (the form asks for sessions of the new enrolment). */
  newHasSessions: boolean;
  /** Only the owner sets a price other than the fee (defaults row 21). */
  canSetPrice: boolean;
  /** Course fee at the new branch; null = none (the owner types the price). */
  feeVnd: number | null;
  /** app_transfer_carry_limit() as of the transfer date; null = not known (no cap in the form). */
  carryLimitVnd: number | null;
  /** The old enrolment's due now (app_tuition_breakdown), null without a price. */
  dueVnd: number | null;
  /** The old enrolment's paid now. */
  paidVnd: number;
};

export type ParsedTransferDraft =
  | {
      ok: true;
      courseId: string;
      toBranchId: string;
      transferOn: string;
      startDate: string;
      sessionsPurchased: number | null;
      /** Null = the course fee (any role); a number is sent only when it differs from the fee. */
      agreedPriceVnd: number | null;
      priceVnd: number;
      priceReleasedVnd: number;
      amountCarriedVnd: number;
      sessionsCarried: number | null;
      reason: string | null;
      /** What the old enrolment will owe (> 0) or hold as credit (< 0) afterwards; null without a price. */
      fromBalanceVnd: number | null;
      /** New price - carried. */
      toBalanceVnd: number;
      /** The old enrolment is left with a balance: staff must confirm (defaults row 123). */
      needsConfirmation: boolean;
    }
  | { ok: false; fields: TransferFieldErrors };

/**
 * The dialog's fields as the save sends them, or what is wrong with each. Rules: the date is not
 * after today (database: transfer_on_check), the new enrolment starts on or after the transfer
 * date (defaults row 135), the carried amount stays within the carry limit, the release within
 * what is due, and a price other than the fee is the owner's.
 */
export function parseTransferDraft(draft: TransferDraft, rules: TransferRules): ParsedTransferDraft {
  const fields: TransferFieldErrors = {};
  if (!draft.courseId) fields.courseId = { code: "transfers.course_required" };
  if (!draft.toBranchId) fields.toBranchId = { code: "validation.required" };

  const dateField = (text: string, key: "transferOn" | "startDate"): string => {
    if (text.trim() === "") {
      fields[key] = { code: "validation.required" };
      return "";
    }
    const d = parseDisplayDate(text);
    if (d === null || d < FIRST_DAY) fields[key] = { code: "transfers.invalid_date" };
    return d ?? "";
  };
  const transferOn = dateField(draft.transferOn, "transferOn");
  const startDate = dateField(draft.startDate, "startDate");
  if (transferOn && !fields.transferOn && transferOn > rules.today) fields.transferOn = { code: "transfers.date_in_future" };
  if (transferOn && startDate && !fields.transferOn && !fields.startDate && startDate < transferOn) fields.startDate = { code: "transfers.start_before_transfer" };

  const moneyField = (text: string, key: "carried" | "released"): number => {
    if (text.trim() === "") {
      fields[key] = { code: "validation.required" };
      return 0;
    }
    const n = parseVnd(text);
    if (n === null || n > MAX_TRANSFER_VND) {
      fields[key] = { code: "transfers.invalid_amount" };
      return 0;
    }
    return n;
  };
  const amountCarriedVnd = moneyField(draft.carried, "carried");
  const priceReleasedVnd = moneyField(draft.released, "released");
  if (!fields.carried && rules.carryLimitVnd !== null && amountCarriedVnd > rules.carryLimitVnd) {
    fields.carried = { code: "transfers.carried_exceeds_paid", meta: { paidVnd: Math.max(rules.carryLimitVnd, 0) } };
  }
  if (!fields.released && priceReleasedVnd > 0) {
    if (rules.dueVnd === null) fields.released = { code: "transfers.release_exceeds_due_plain" };
    else if (priceReleasedVnd > rules.dueVnd) fields.released = { code: "transfers.release_exceeds_due", meta: { dueVnd: Math.max(rules.dueVnd, 0) } };
  }

  const countField = (text: string, key: "sessionsCarried" | "sessionsPurchased", min: number): number | null => {
    const s = text.trim();
    if (s === "") {
      fields[key] = { code: "validation.required" };
      return null;
    }
    if (!/^\d{1,5}$/.test(s) || Number(s) > MAX_TRANSFER_SESSIONS || Number(s) < min) {
      fields[key] = { code: "transfers.invalid_amount" };
      return null;
    }
    return Number(s);
  };
  const sessionsCarried = rules.oldHasSessions ? countField(draft.sessionsCarried, "sessionsCarried", 0) : null;
  const sessionsPurchased = rules.newHasSessions ? countField(draft.sessionsPurchased, "sessionsPurchased", 1) : null;

  // The new price: the fee unless the owner typed another.
  let agreedPriceVnd: number | null = null;
  let priceVnd = rules.feeVnd ?? 0;
  const priceText = draft.price.trim();
  if (priceText === "") {
    if (rules.feeVnd === null) fields.price = { code: "transfers.price_required" };
  } else {
    const n = parseVnd(priceText);
    if (n === null || n > MAX_TRANSFER_VND) fields.price = { code: "transfers.invalid_price" };
    else if (n !== rules.feeVnd) {
      if (!rules.canSetPrice) fields.price = { code: "transfers.price_owner_only" };
      else {
        agreedPriceVnd = n;
        priceVnd = n;
      }
    }
  }

  const reason = cleanNote(draft.reason);
  if (reason !== null && noteLength(reason) > TRANSFER_REASON_MAX) fields.reason = { code: "validation.too_long" };

  const b = transferBalances({ dueVnd: rules.dueVnd, paidVnd: rules.paidVnd, releasedVnd: priceReleasedVnd, carriedVnd: amountCarriedVnd, newPriceVnd: priceVnd });
  const needsConfirmation = b.fromBalanceVnd !== null && b.fromBalanceVnd !== 0;
  if (needsConfirmation && !draft.confirmBalance && Object.keys(fields).length === 0) fields.confirm = { code: "transfers.confirm_balance" };

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return {
    ok: true,
    courseId: draft.courseId,
    toBranchId: draft.toBranchId,
    transferOn,
    startDate,
    sessionsPurchased,
    agreedPriceVnd,
    priceVnd,
    priceReleasedVnd,
    amountCarriedVnd,
    sessionsCarried,
    reason,
    fromBalanceVnd: b.fromBalanceVnd,
    toBalanceVnd: b.toBalanceVnd ?? 0,
    needsConfirmation,
  };
}

/** Whether the typed figures differ from the proposal (the form says so; the reason is optional). */
export function differsFromTransferProposal(figures: { amountCarriedVnd: number; priceReleasedVnd: number }, proposal: { carriedVnd: number; releasedVnd: number }): boolean {
  return figures.amountCarriedVnd !== proposal.carriedVnd || figures.priceReleasedVnd !== proposal.releasedVnd;
}

/** The placement of the student in a class of the new course (AC4): the earliest join date allowed. */
export function placementJoinDate(startDate: string, classStartDate: string): string {
  return startDate > classStartDate ? startDate : classStartDate;
}
