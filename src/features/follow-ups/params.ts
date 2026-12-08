// Overdue list and My tasks screens (issue #118): the URL state. Pure: no I/O, unit tested.
// Filters live in the URL (plain GET forms), so they work before JavaScript loads.
import { z } from "zod";
import {
  decodeOverdueCursor,
  decodeTaskCursor,
  OVERDUE_AGE_BUCKETS,
  TASK_LIST_STATUSES,
  TASK_SCOPES,
  type OverdueAgeBucket,
  type OverdueCursor,
  type TaskCursor,
  type TaskListStatus,
  type TaskScope,
} from "@/modules/records/overdue-params";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export type OverdueParams = {
  /** A branch named in the URL; the page checks it against the user's branches. */
  branchId: string | null;
  /** `?branch=` is present but not a UUID: ignored with a notice (never a silent widening). */
  branchProblem: boolean;
  bucket: OverdueAgeBucket | null;
  cursor: OverdueCursor | null;
};

const uuidOf = (v: string | string[] | undefined) => {
  const p = z.uuid().safeParse(first(v));
  return p.success ? p.data.toLowerCase() : null;
};

/** Lenient like the other GET pages: malformed values are dropped, never an error page. */
export function parseOverdueParams(raw: Raw): OverdueParams {
  const typed = (first(raw.branch) ?? "").trim();
  const branchId = uuidOf(typed);
  const bucket = z.enum(OVERDUE_AGE_BUCKETS).safeParse(first(raw.age));
  return {
    branchId,
    branchProblem: typed !== "" && branchId === null,
    bucket: bucket.success ? bucket.data : null,
    cursor: decodeOverdueCursor(first(raw.after)),
  };
}

export function overdueQuery(p: { branchId?: string | null; bucket?: OverdueAgeBucket | null; after?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.bucket) s.set("age", p.bucket);
  if (p.after) s.set("after", p.after);
  const out = s.toString();
  return out ? `?${out}` : "";
}

export type TaskParams = {
  branchId: string | null;
  branchProblem: boolean;
  scope: TaskScope;
  status: TaskListStatus;
  cursor: TaskCursor | null;
};

export function parseTaskParams(raw: Raw): TaskParams {
  const typed = (first(raw.branch) ?? "").trim();
  const branchId = uuidOf(typed);
  const scope = z.enum(TASK_SCOPES).safeParse(first(raw.scope));
  const status = z.enum(TASK_LIST_STATUSES).safeParse(first(raw.status));
  return {
    branchId,
    branchProblem: typed !== "" && branchId === null,
    scope: scope.success ? scope.data : "mine",
    status: status.success ? status.data : "open",
    cursor: decodeTaskCursor(first(raw.after)),
  };
}

export function taskQuery(p: { branchId?: string | null; scope?: TaskScope; status?: TaskListStatus; after?: string | null }): string {
  const s = new URLSearchParams();
  if (p.branchId) s.set("branch", p.branchId);
  if (p.scope && p.scope !== "mine") s.set("scope", p.scope);
  if (p.status && p.status !== "open") s.set("status", p.status);
  if (p.after) s.set("after", p.after);
  const out = s.toString();
  return out ? `?${out}` : "";
}
