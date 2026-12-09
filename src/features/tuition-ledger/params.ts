// Tuition ledger screen and export (issue #89): the URL state, shared by the page and the
// export route so the file always holds what the screen shows. Pure: no I/O, unit tested.
import { z } from "zod";
import { ENROLMENT_STATUSES, LEDGER_STATUS_FILTERS, type EnrolmentStatus, type LedgerStatusFilter } from "@/db/schema";
import {
  decodeTuitionLedgerCursor,
  tuitionLedgerFilterSchema,
  type TuitionLedgerCursor,
  type TuitionLedgerFilter,
} from "@/modules/records/ledger-params";

/**
 * Which enrolments the ledger lists when the URL names no enrolment status. OPEN DECISION (owner):
 * whether finished and cancelled enrolments show by default. Until decided only active ones do,
 * because the ledger answers "who owes what now"; the status filter's "all" option reaches the rest.
 * Change this one constant to change the default everywhere (screen and export).
 */
export const DEFAULT_LEDGER_ENROLMENT_STATUSES: readonly EnrolmentStatus[] = ["active"];

/** The status filter's value for "every enrolment status". */
export const ENROLMENT_FILTER_ALL = "all";

export type LedgerParams = {
  /** A branch named in the URL; the page checks it against the user's branches. */
  branchId: string | null;
  /** Tuition status, or `overdue` (overdue today, #257). */
  status: LedgerStatusFilter | null;
  /** One status, or null = every status ("all" in the URL). Absent in the URL = the default. */
  enrolmentStatuses: readonly EnrolmentStatus[] | null;
  courseId: string | null;
  salespersonId: string | null;
  /** `YYYY-MM-DD`, from the `dd/MM/yyyy` the user typed. */
  dueFrom: string | null;
  dueTo: string | null;
  /** `?branch=` is present but not a UUID: the page ignores it with a notice, the export answers 422. */
  branchProblem: boolean;
  /** A date was typed but is not a date, or the range ends before it starts (both dates ignored). */
  dateProblem: boolean;
  cursor: TuitionLedgerCursor | null;
};

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** `dd/MM/yyyy` (also `d/M/yyyy`) to `YYYY-MM-DD`; null for anything else, including 31/02. */
export function parseLedgerDate(input: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input.trim());
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * Reads the screen state from the URL. Lenient like the other GET pages: malformed values are
 * dropped (an edited URL shows the default list, never an error page). A malformed branch is
 * flagged (`branchProblem`) because "all my branches" in its place would be a silent widening:
 * the page says so, the export refuses it. A well-formed branch id outside the user's branches is
 * refused by the entry point, not here.
 */
export function parseLedgerParams(raw: Raw): LedgerParams {
  const uuid = (v: string | string[] | undefined) => {
    const p = z.uuid().safeParse(first(v));
    return p.success ? p.data.toLowerCase() : null;
  };
  const status = z.enum(LEDGER_STATUS_FILTERS).safeParse(first(raw.status));
  const enrolment = first(raw.enrolment);
  const enrolmentStatus = z.enum(ENROLMENT_STATUSES).safeParse(enrolment);
  const typedFrom = (first(raw.from) ?? "").trim();
  const typedTo = (first(raw.to) ?? "").trim();
  let dueFrom = typedFrom ? parseLedgerDate(typedFrom) : null;
  let dueTo = typedTo ? parseLedgerDate(typedTo) : null;
  let dateProblem = (typedFrom !== "" && dueFrom === null) || (typedTo !== "" && dueTo === null);
  if (!dateProblem && dueFrom && dueTo && dueFrom > dueTo) dateProblem = true;
  if (dateProblem) {
    dueFrom = null;
    dueTo = null;
  }
  const typedBranch = (first(raw.branch) ?? "").trim();
  const branchId = uuid(typedBranch);
  return {
    branchId,
    branchProblem: typedBranch !== "" && branchId === null,
    status: status.success ? status.data : null,
    enrolmentStatuses:
      enrolment === ENROLMENT_FILTER_ALL ? null : enrolmentStatus.success ? [enrolmentStatus.data] : DEFAULT_LEDGER_ENROLMENT_STATUSES,
    courseId: uuid(raw.course),
    salespersonId: uuid(raw.salesperson),
    dueFrom,
    dueTo,
    dateProblem,
    cursor: decodeTuitionLedgerCursor(first(raw.after)),
  };
}

/** The value of the enrolment status select for a state. */
export function enrolmentFilterValue(p: Pick<LedgerParams, "enrolmentStatuses">): string {
  if (p.enrolmentStatuses === null) return ENROLMENT_FILTER_ALL;
  const same =
    p.enrolmentStatuses.length === DEFAULT_LEDGER_ENROLMENT_STATUSES.length &&
    p.enrolmentStatuses.every((s) => DEFAULT_LEDGER_ENROLMENT_STATUSES.includes(s));
  return same ? "" : p.enrolmentStatuses[0];
}

const ddMmYyyy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** The URL query for a state (filters live in the URL). Omits empty values and the default enrolment filter. */
export function ledgerQuery(p: Partial<Omit<LedgerParams, "cursor" | "dateProblem" | "branchProblem">> & { after?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.status) s.set("status", p.status);
  if (p.enrolmentStatuses !== undefined) {
    const v = enrolmentFilterValue({ enrolmentStatuses: p.enrolmentStatuses });
    if (v) s.set("enrolment", v);
  }
  if (p.courseId) s.set("course", p.courseId);
  if (p.salespersonId) s.set("salesperson", p.salespersonId);
  if (p.dueFrom) s.set("from", ddMmYyyy(p.dueFrom));
  if (p.dueTo) s.set("to", ddMmYyyy(p.dueTo));
  if (p.after) s.set("after", p.after);
  const out = s.toString();
  return out ? `?${out}` : "";
}

/** The strict filter the database layer takes, for branches the caller already resolved. */
export function ledgerFilter(p: LedgerParams, branchIds: readonly string[]): TuitionLedgerFilter {
  return tuitionLedgerFilterSchema.parse({
    branchIds: [...branchIds],
    statuses: p.status ? [p.status] : null,
    enrolmentStatuses: p.enrolmentStatuses ? [...p.enrolmentStatuses] : null,
    courseId: p.courseId,
    salespersonId: p.salespersonId,
    dueFrom: p.dueFrom,
    dueTo: p.dueTo,
  });
}
