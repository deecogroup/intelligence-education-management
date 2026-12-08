// Overdue list and follow-up tasks (issue #118): filter shape, page sizes and keyset cursors.
// Pure: no I/O, so the rules are unit tested and shared by the pages and their tests.
import { z } from "zod";

/** Rows per screen page of the overdue list and of the task list. */
export const OVERDUE_PAGE_SIZE = 50;
export const OVERDUE_MAX_PAGE = 200;

/**
 * Age buckets of the overdue list (AC3), counted in days since the oldest unpaid due date
 * (`days_overdue` of app_tuition_overdue): 0-7, 8-30 and more than 30 days.
 */
export const OVERDUE_AGE_BUCKETS = ["0-7", "8-30", "30+"] as const;
export type OverdueAgeBucket = (typeof OVERDUE_AGE_BUCKETS)[number];

/** Inclusive day range of a bucket (`max` null = no upper limit). */
export const OVERDUE_BUCKET_RANGE: Record<OverdueAgeBucket, { min: number; max: number | null }> = {
  "0-7": { min: 0, max: 7 },
  "8-30": { min: 8, max: 30 },
  "30+": { min: 31, max: null },
};

/** The bucket a number of days overdue falls in. */
export function ageBucketOf(daysOverdue: number): OverdueAgeBucket {
  if (daysOverdue <= 7) return "0-7";
  if (daysOverdue <= 30) return "8-30";
  return "30+";
}

export type OverdueFilter = {
  /** Branches to list, already resolved against the session; empty = no rows. */
  branchIds: readonly string[];
  bucket: OverdueAgeBucket | null;
};

/** Strict shape of an overdue-list filter (the database limits rows to the caller's branches again). */
export const overdueFilterSchema = z.strictObject({
  branchIds: z.array(z.uuid()).max(1000),
  bucket: z.enum(OVERDUE_AGE_BUCKETS).nullable(),
});

/** Keyset position of the overdue list: oldest unpaid due date first, then enrolment id. */
export type OverdueCursor = { overdueSince: string; enrolmentId: string };

/** Keyset position of the task list: due date, then task id. */
export type TaskCursor = { dueOn: string; taskId: string };

const encode = (v: readonly string[]) => Buffer.from(JSON.stringify(v), "utf8").toString("base64url");
const decode = (raw: string | null | undefined): unknown => {
  if (!raw || raw.length > 400) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
};
const pair = z.tuple([z.iso.date(), z.uuid()]);

export function encodeOverdueCursor(c: OverdueCursor): string {
  return encode([c.overdueSince, c.enrolmentId]);
}
/** The cursor, or null when absent or malformed (the page then starts from the top). */
export function decodeOverdueCursor(raw: string | null | undefined): OverdueCursor | null {
  const p = pair.safeParse(decode(raw));
  return p.success ? { overdueSince: p.data[0], enrolmentId: p.data[1].toLowerCase() } : null;
}
export function encodeTaskCursor(c: TaskCursor): string {
  return encode([c.dueOn, c.taskId]);
}
export function decodeTaskCursor(raw: string | null | undefined): TaskCursor | null {
  const p = pair.safeParse(decode(raw));
  return p.success ? { dueOn: p.data[0], taskId: p.data[1].toLowerCase() } : null;
}

/** Longest contact outcome (follow_up_task_outcome_check: 1 to 1000 characters, trimmed). */
export const FOLLOW_UP_OUTCOME_MAX = 1000;

/** Which tasks the task list shows: the caller's own, or every task of the caller's branches. */
export const TASK_SCOPES = ["mine", "branch"] as const;
export type TaskScope = (typeof TASK_SCOPES)[number];
export const TASK_LIST_STATUSES = ["open", "done"] as const;
export type TaskListStatus = (typeof TASK_LIST_STATUSES)[number];

export type TaskFilter = {
  branchIds: readonly string[];
  scope: TaskScope;
  status: TaskListStatus;
};
