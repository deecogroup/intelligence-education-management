// Monthly commission statements (issue #153, slice D). Input schemas and the pure rules the service, the
// screens and the exports share. No I/O.
//
// A month is `YYYY-MM` in the input and the first day of the month in the database. A month has
// ended once the tenant's local date is in a later month (defaults row 172).
import { z } from "zod";
import { addMonths, monthDateBounds, monthOfDate, parseMonth } from "@/features/commission/form";

export { addMonths, monthDateBounds, monthOfDate, parseMonth };

export const STATEMENT_STATUSES = ["draft", "approved"] as const;
export type StatementStatus = (typeof STATEMENT_STATUSES)[number];
export const EXPORT_FORMATS = ["xlsx", "pdf"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** Most lines one month export may hold (the writer builds the file in memory). */
export const MAX_EXPORT_LINES = 20_000;

export const listSchema = z.strictObject({
  month: z.string().trim().optional(),
  branchId: z.uuid().optional(),
  status: z.enum(STATEMENT_STATUSES).optional(),
});
export const buildSchema = z.strictObject({ month: z.string().trim(), branchId: z.uuid() });
export const statementSchema = z.strictObject({ statementId: z.uuid() });
export const versionedSchema = z.strictObject({ statementId: z.uuid(), version: z.number().int().min(1) });
export const approvalsSchema = z.strictObject({ branchId: z.uuid().optional() });
export const exportOneSchema = z.strictObject({ statementId: z.uuid(), format: z.string() });
export const exportMonthSchema = z.strictObject({ month: z.string().trim(), branchId: z.uuid() });

/** The month before the one `today` (a local date `YYYY-MM-DD`) is in: the default of the statements list. */
export const previousMonth = (today: string): string => addMonths(monthOfDate(today), -1);

/** A statement's month has ended (row 172): the local date is in a later month. `month` is `YYYY-MM`. */
export const monthHasEnded = (month: string, today: string): boolean => monthOfDate(today) > month;

/** Lines' commission plus the tier bonus; may be negative (voids and refunds, row 171). */
export function statementTotal(linesTotalVnd: number, tierBonusVnd: number): number {
  const total = linesTotalVnd + tierBonusVnd;
  if (!Number.isSafeInteger(total)) throw new Error("commission statement total is not a safe integer");
  return total;
}

/** `hoa-hong-<YYYY-MM>-<first 8 chars of the id>.<ext>`: ASCII only, safe in a header. */
export function exportFileName(month: string, id: string, ext: ExportFormat): string {
  const short = id.replace(/[^0-9a-fA-F]/g, "").slice(0, 8).toLowerCase();
  const m = /^\d{4}-\d{2}$/.test(month) ? month : "0000-00";
  return `hoa-hong-${m}-${short}.${ext}`;
}

/** The `YYYY-MM-DD` first-of-month date the database stores, as `YYYY-MM`. */
export const monthOfPeriod = (periodMonth: string): string => periodMonth.slice(0, 7);

/** URL state of the statements list: lenient, a malformed value is dropped and reported. */
type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
export type StatementParams = { month: string | undefined; monthProblem: boolean; branchId: string | null };
export function parseStatementParams(raw: Raw): StatementParams {
  const m = first(raw.month);
  const month = m === "" ? undefined : (parseMonth(m) ?? undefined);
  const b = z.uuid().safeParse(first(raw.branch));
  return { month, monthProblem: m !== "" && month === undefined, branchId: b.success ? b.data.toLowerCase() : null };
}
