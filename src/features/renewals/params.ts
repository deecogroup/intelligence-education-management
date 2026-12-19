// Renewal list URL state (issue #127). Pure: no I/O, unit tested. Filters live in the URL (a plain
// GET form, so they work before JavaScript loads). Lenient like the other GET pages: a malformed
// value is dropped, never an error page.
import { z } from "zod";
import { RENEWAL_STATUS_FILTERS, type RenewalStatusFilter } from "./types";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export type RenewalCursor = { dueOn: string; id: string };

const CURSOR = /^(\d{4}-\d{2}-\d{2})_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export const encodeRenewalCursor = (c: RenewalCursor): string => `${c.dueOn}_${c.id}`;

export function decodeRenewalCursor(raw: string | undefined | null): RenewalCursor | null {
  const m = CURSOR.exec((raw ?? "").trim().toLowerCase());
  if (!m) return null;
  // A real calendar day, so the database never sees an invalid date.
  const d = new Date(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== m[1]) return null;
  return { dueOn: m[1], id: m[2] };
}

/** `any` is the explicit "everybody" (sales default to `me` when the parameter is absent). */
export type RenewalSalespersonParam = "me" | "none" | "any" | string;

export type RenewalListParams = {
  branchId: string | null;
  /** `?branch=` is present but not a UUID: ignored with a notice (never a silent widening). */
  branchProblem: boolean;
  status: RenewalStatusFilter;
  /** null = the parameter is absent (the page applies the role's default). */
  salesperson: RenewalSalespersonParam | null;
  courseId: string | null;
  dueFrom: string | null;
  dueTo: string | null;
  /** `YYYY-MM`: the month the course ended (the owner overview's renewal rate, #157). */
  ended: string | null;
  cursor: RenewalCursor | null;
};

const uuidOf = (v: string | string[] | undefined) => {
  const p = z.uuid().safeParse((first(v) ?? "").trim());
  return p.success ? p.data.toLowerCase() : null;
};
const dateOf = (v: string | string[] | undefined) => {
  const s = (first(v) ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
};

const monthOfParam = (v: string | string[] | undefined) => {
  const s = (first(v) ?? "").trim();
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(s) ? s : null;
};

export function parseRenewalListParams(raw: Raw): RenewalListParams {
  const typedBranch = (first(raw.branch) ?? "").trim();
  const branchId = uuidOf(typedBranch);
  const status = z.enum(RENEWAL_STATUS_FILTERS).safeParse(first(raw.status));
  const sp = (first(raw.salesperson) ?? "").trim().toLowerCase();
  const salesperson: RenewalSalespersonParam | null =
    sp === "me" || sp === "none" || sp === "any" ? sp : uuidOf(sp);
  return {
    branchId,
    branchProblem: typedBranch !== "" && branchId === null,
    status: status.success ? status.data : "open",
    salesperson,
    courseId: uuidOf(raw.course),
    dueFrom: dateOf(raw.dueFrom),
    dueTo: dateOf(raw.dueTo),
    ended: monthOfParam(raw.ended),
    cursor: decodeRenewalCursor(first(raw.after)),
  };
}

export function renewalListQuery(p: Partial<Omit<RenewalListParams, "branchProblem" | "cursor">> & { after?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.status && p.status !== "open") s.set("status", p.status);
  if (p.salesperson) s.set("salesperson", p.salesperson);
  if (p.courseId) s.set("course", p.courseId);
  if (p.dueFrom) s.set("dueFrom", p.dueFrom);
  if (p.dueTo) s.set("dueTo", p.dueTo);
  if (p.ended) s.set("ended", p.ended);
  if (p.after) s.set("after", p.after);
  const out = s.toString();
  return out ? `?${out}` : "";
}

/** Whether any filter other than the role's default view is applied (for the audit and the empty state). */
export function hasRenewalFilters(p: Pick<RenewalListParams, "branchId" | "status" | "salesperson" | "courseId" | "dueFrom" | "dueTo"> & { ended?: string | null }): boolean {
  return p.branchId !== null || p.status !== "open" || p.salesperson !== null || p.courseId !== null || p.dueFrom !== null || p.dueTo !== null || (p.ended ?? null) !== null;
}
