// Payment schedule form (issue #83): the input schema of the save, and the pure rules the editor
// and the service share. No I/O: imported by the client editor and by the service.
//
// - The editor keeps each instalment as typed text (due date `dd/MM/yyyy`, amount with or without
//   thousand separators) and parses it with parseScheduleDraft() before saving; the server
//   receives ISO dates and whole VND (ADR 0007) and validates them again with
//   savePaymentScheduleSchema. The database (app_replace_payment_schedule, migration 0036) is the
//   real control: sum, maximum, paid instalments, concurrency.
// - AC1: without a schedule, one instalment of the whole agreed price due on the start date.
// - AC2: the amounts must add up exactly to the agreed price; the message shows the difference.
// - AC3: an instalment with payments cannot be removed nor lowered below what was paid, while the
//   enrolment's payments do not cover the agreed price (#84, migration 0038: the database checks
//   it only while total paid < new schedule total; when everything is paid, any split that adds
//   up to the price is accepted, since every instalment shows paid anyway).
import { z } from "zod";
import type { ErrorCode } from "@/lib/errors";
import { parseVnd } from "@/lib/format/money";

/** Default of the tenant setting payments.max_instalments (defaults row 46). */
export const DEFAULT_MAX_INSTALMENTS = 6;
/** The database's upper bound for payments.max_instalments. */
export const MAX_INSTALMENTS_LIMIT = 99;
/** Largest amount of one instalment (CHECK amount_vnd < 10^12, migration 0032). */
export const MAX_INSTALMENT_VND = 999_999_999_999;

/** Due dates the database accepts (payment_schedule_due_date_check). */
const FIRST_DAY = "2000-01-01";
const LAST_DAY = "2099-12-31";

export const instalmentInputSchema = z.strictObject({
  /** A kept instalment's id; null for a new one. */
  id: z.uuid().nullable(),
  dueDate: z.iso.date("payment_schedule.invalid_date").refine((d) => d >= FIRST_DAY && d <= LAST_DAY, "payment_schedule.invalid_date"),
  amountVnd: z
    .int("payment_schedule.invalid_amount")
    .min(1, "payment_schedule.invalid_amount")
    .max(MAX_INSTALMENT_VND, "payment_schedule.invalid_amount"),
});

export const savePaymentScheduleSchema = z.strictObject({
  enrolmentId: z.uuid(),
  /** The schedule stamp the screen loaded (optimistic concurrency). */
  stamp: z.string().min(1).max(64),
  instalments: z.array(instalmentInputSchema).min(1, "payment_schedule.empty").max(MAX_INSTALMENTS_LIMIT, "payment_schedule.too_many"),
});
export type SavePaymentScheduleInput = z.input<typeof savePaymentScheduleSchema>;
export type InstalmentInput = z.output<typeof instalmentInputSchema>;

/**
 * Instalments in due date order, as the database requires (equal dates keep the typed order).
 * Array.prototype.sort is stable.
 */
export function byDueDate<T extends { dueDate: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
}

const DMY = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A date typed as `dd/MM/yyyy` (glossary "Dates"; `d/M/yyyy`, `.` or `-` separators too, and
 * ISO `yyyy-MM-dd`) as ISO `yyyy-MM-dd`, or null when it is not a real calendar day.
 */
export function parseDisplayDate(text: string): string | null {
  const s = text.trim();
  let y: number, m: number, d: number;
  const dmy = DMY.exec(s);
  const ymd = YMD.exec(s);
  if (dmy) [d, m, y] = [Number(dmy[1]), Number(dmy[2]), Number(dmy[3])];
  else if (ymd) [y, m, d] = [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])];
  else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** An ISO date as the editor shows it (`dd/MM/yyyy`). */
export function toDisplayDate(iso: string): string {
  const m = YMD.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** Thousand separators for an amount field: `1500000` → `1.500.000`. */
export function toDisplayAmount(vnd: number): string {
  return String(vnd).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** One instalment as the editor holds it. */
export type InstalmentDraft = {
  /** Stable key for React; the stored id when kept. */
  key: string;
  id: string | null;
  /** As typed: `dd/MM/yyyy`. */
  dueDate: string;
  /** As typed: digits with or without thousand separators. */
  amount: string;
  /** What was paid against the stored instalment (0 for a new one). */
  paidVnd: number;
};

/** A stored instalment the editor starts from. */
export type StoredInstalment = { id: string; dueDate: string; amountVnd: number; paidVnd: number };

/**
 * The editor's starting rows: the stored instalments, or with none (AC1) one instalment of the
 * whole agreed price due on the enrolment's start date. Empty without an agreed price.
 */
export function initialDrafts(stored: readonly StoredInstalment[], proposal: { startDate: string; agreedPriceVnd: number | null }): InstalmentDraft[] {
  if (stored.length > 0) {
    return stored.map((i) => ({ key: i.id, id: i.id, dueDate: toDisplayDate(i.dueDate), amount: toDisplayAmount(i.amountVnd), paidVnd: i.paidVnd }));
  }
  if (proposal.agreedPriceVnd === null || proposal.agreedPriceVnd <= 0) return [];
  return [{ key: "new-1", id: null, dueDate: toDisplayDate(proposal.startDate), amount: toDisplayAmount(proposal.agreedPriceVnd), paidVnd: 0 }];
}

/** Total of the amounts that parse, and how far it is from the agreed price (for the live summary). */
export function draftTotals(drafts: readonly InstalmentDraft[], agreedPriceVnd: number) {
  let total = 0;
  for (const d of drafts) total += parseVnd(d.amount) ?? 0;
  return { totalVnd: total, differenceVnd: agreedPriceVnd - total };
}

/** Meta of `payment_schedule.sum_mismatch`: the figures and whether the total is short or over. */
export function sumMismatchMeta(agreedVnd: number, totalVnd: number) {
  return {
    agreedVnd,
    totalVnd,
    differenceVnd: Math.abs(agreedVnd - totalVnd),
    direction: totalVnd < agreedVnd ? "short" : "over",
  };
}

export type DraftFieldErrors = { dueDate?: ErrorCode; amount?: ErrorCode };
export type FormError = { code: ErrorCode; meta?: Record<string, string | number> };

export type ParsedDraft =
  | { ok: true; instalments: InstalmentInput[] }
  | { ok: false; rows: Record<number, DraftFieldErrors>; form: FormError | null };

/**
 * Whether AC3's paid-instalment rules apply: while the enrolment's payments (`paidVnd`, not
 * voided) are less than the schedule's total. A save must add up to the agreed price (AC2), so the
 * editor compares with the agreed price, as the database does with the new total.
 */
export function paidInstalmentsLocked(paidVnd: number, agreedPriceVnd: number): boolean {
  return paidVnd < agreedPriceVnd;
}

/**
 * The editor's rows as the save sends them (in due date order), or what is wrong: per row (date,
 * amount, AC3 below paid) and for the whole form (none, more than the maximum, AC2 sum). Row
 * errors come first: the sum is only checked when every amount parses. `paidVnd` is what the
 * enrolment's payments add up to; without it the AC3 checks always apply.
 */
export function parseScheduleDraft(
  drafts: readonly InstalmentDraft[],
  rules: { agreedPriceVnd: number; maxInstalments: number; paidVnd?: number; stored?: readonly { id: string; paidVnd: number }[] },
): ParsedDraft {
  if (drafts.length === 0) return { ok: false, rows: {}, form: { code: "payment_schedule.empty" } };
  const rows: Record<number, DraftFieldErrors> = {};
  const out: InstalmentInput[] = [];
  drafts.forEach((d, i) => {
    const e: DraftFieldErrors = {};
    const due = parseDisplayDate(d.dueDate);
    if (d.dueDate.trim() === "") e.dueDate = "validation.required";
    else if (due === null || due < FIRST_DAY || due > LAST_DAY) e.dueDate = "payment_schedule.invalid_date";
    const amount = d.amount.trim() === "" ? null : parseVnd(d.amount);
    if (d.amount.trim() === "") e.amount = "validation.required";
    else if (amount === null || amount < 1) e.amount = "payment_schedule.invalid_amount";
    if (e.dueDate || e.amount) rows[i] = e;
    else out.push({ id: d.id, dueDate: due!, amountVnd: amount! });
  });
  if (Object.keys(rows).length > 0) return { ok: false, rows, form: null };
  if (drafts.length > rules.maxInstalments) {
    return { ok: false, rows, form: { code: "payment_schedule.too_many", meta: { max: rules.maxInstalments } } };
  }
  const total = out.reduce((s, i) => s + i.amountVnd, 0);
  if (total !== rules.agreedPriceVnd) {
    return { ok: false, rows, form: { code: "payment_schedule.sum_mismatch", meta: sumMismatchMeta(rules.agreedPriceVnd, total) } };
  }
  // AC3, as the database checks it after the save (#84): the enrolment's total payments are spread
  // oldest first (new order) over the new amounts; while they do not cover the new total, no kept
  // instalment may end up with less paid than it shows now and none with payments may be removed.
  const totalPaid = rules.paidVnd ?? drafts.reduce((s, d) => s + (d.id ? d.paidVnd : 0), 0);
  if (paidInstalmentsLocked(totalPaid, total)) {
    const ordered = out.map((o, idx) => ({ ...o, idx })).sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : a.idx - b.idx));
    const newPaid = spreadPaid(totalPaid, ordered.map((o) => o.amountVnd));
    const below: Record<number, DraftFieldErrors> = {};
    ordered.forEach((o, k) => {
      if (o.id !== null && newPaid[k] < drafts[o.idx].paidVnd) below[o.idx] = { amount: "payment_schedule.below_paid" };
    });
    if (Object.keys(below).length > 0) return { ok: false, rows: below, form: null };
    const kept = new Set(out.map((o) => o.id));
    const removed = (rules.stored ?? []).some((s) => s.paidVnd > 0 && !kept.has(s.id));
    if (removed) return { ok: false, rows: {}, form: { code: "payment_schedule.paid_removed" } };
  }
  return { ok: true, instalments: byDueDate(out) };
}

/** Payments applied oldest instalment first: each takes min(amount, what is left). */
export function spreadPaid(totalPaidVnd: number, amounts: readonly number[]): number[] {
  let left = totalPaidVnd;
  return amounts.map((a) => {
    const take = Math.min(a, Math.max(left, 0));
    left -= take;
    return take;
  });
}

/**
 * The value of the tenant setting payments.max_instalments as the database reads it: a JSON
 * whole number 1 to 99, else the default (the database refuses a save with a malformed value).
 * @deprecated Read settings with getTenantSettings() from "@/lib/settings" (ADR 0013); kept for its tests.
 */
export function readMaxInstalments(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_INSTALMENTS_LIMIT ? value : DEFAULT_MAX_INSTALMENTS;
}

/** Default of payments.schedule_roles (defaults row 46): the tuition roles. */
export const DEFAULT_SCHEDULE_ROLES = ["owner", "branch_manager", "accountant", "sales"] as const;

/** The value of payments.schedule_roles: a JSON array of role names, else the default.
 * @deprecated Read settings with getTenantSettings() from "@/lib/settings" (ADR 0013); kept for its tests.
 */
export function readScheduleRoles(value: unknown): readonly string[] {
  return Array.isArray(value) && value.every((r) => typeof r === "string") ? value : DEFAULT_SCHEDULE_ROLES;
}
