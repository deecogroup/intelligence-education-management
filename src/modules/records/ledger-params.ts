// Tuition ledger (issue #89): filter shape, page sizes and the keyset cursor. Pure: no I/O, so the
// rules are unit tested and shared by the page, the export route and their tests.
// architecture.md §4, "Migrated: tuition ledger".
import { z } from "zod";
import {
  ENROLMENT_STATUSES,
  LEDGER_STATUS_FILTERS,
  type EnrolmentStatus,
  type LedgerStatusFilter,
} from "@/db/schema";

/** Rows per screen page. */
export const TUITION_LEDGER_PAGE_SIZE = 50;
/** Largest page a screen may ask for (the database allows up to TUITION_LEDGER_EXPORT_MAX). */
export const TUITION_LEDGER_MAX_PAGE = 200;
/** Most rows in one Excel export (app_tuition_ledger's p_limit cap); more = truncated, reported. */
export const TUITION_LEDGER_EXPORT_MAX = 10_000;

/**
 * The ledger filter (AC2). Each optional field absent or null = no filter.
 * - `branchIds`: the branches to list, already resolved against the session with
 *   branchScopeFromSelection() / requireBranchAccess() (the switcher's "all branches" = every
 *   branch of the user's). Empty = no rows. The database limits rows to the context's branches
 *   whatever is passed.
 * - `statuses`: tuition status; an overpaid enrolment (credit) is `paid` with a negative balance.
 *   `overdue` (#257) also matches the rows overdue today; several values match any of them.
 * - `enrolmentStatuses`: enrolment status (active, finished, cancelled).
 * - `dueFrom` / `dueTo`: calendar dates `YYYY-MM-DD`, inclusive; the row's NEXT instalment due
 *   date is in the range. With either set, rows without a next due date are left out.
 */
export type TuitionLedgerFilter = {
  branchIds: readonly string[];
  statuses?: readonly LedgerStatusFilter[] | null;
  enrolmentStatuses?: readonly EnrolmentStatus[] | null;
  courseId?: string | null;
  salespersonId?: string | null;
  dueFrom?: string | null;
  dueTo?: string | null;
};

const uniqueList = <T extends readonly [string, ...string[]]>(values: T) =>
  z
    .array(z.enum(values))
    .max(values.length)
    .transform((v) => [...new Set(v)]);

/**
 * Strict shape of a filter (for server actions and route handlers, ADR 0007): unknown keys,
 * unknown statuses, malformed ids or dates and a range ending before it starts are refused.
 * `branchIds` is NOT checked against the session here.
 */
export const tuitionLedgerFilterSchema = z
  .strictObject({
    branchIds: z.array(z.uuid()).max(1000),
    statuses: uniqueList(LEDGER_STATUS_FILTERS).nullish(),
    enrolmentStatuses: uniqueList(ENROLMENT_STATUSES).nullish(),
    courseId: z.uuid().nullish(),
    salespersonId: z.uuid().nullish(),
    dueFrom: z.iso.date().nullish(),
    dueTo: z.iso.date().nullish(),
  })
  .refine((f) => !f.dueFrom || !f.dueTo || f.dueFrom <= f.dueTo, {
    path: ["dueTo"],
    message: "range",
  });

/** Keyset position: the last row's sort name (folded student name), student id and enrolment id. */
export type TuitionLedgerCursor = {
  sortName: string;
  studentId: string;
  enrolmentId: string;
};

/** Opaque cursor: base64url of the last row's three sort keys. */
export function encodeTuitionLedgerCursor(c: TuitionLedgerCursor): string {
  return Buffer.from(
    JSON.stringify([c.sortName, c.studentId, c.enrolmentId]),
    "utf8",
  ).toString("base64url");
}

/** The cursor, or null when absent or malformed (the page then starts from the top). */
export function decodeTuitionLedgerCursor(
  raw: string | null | undefined,
): TuitionLedgerCursor | null {
  if (!raw || raw.length > 1200) return null;
  try {
    const v: unknown = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    );
    const parsed = z
      .tuple([z.string().max(600), z.uuid(), z.uuid()])
      .safeParse(v);
    return parsed.success
      ? {
          sortName: parsed.data[0],
          studentId: parsed.data[1].toLowerCase(),
          enrolmentId: parsed.data[2].toLowerCase(),
        }
      : null;
  } catch {
    return null;
  }
}
