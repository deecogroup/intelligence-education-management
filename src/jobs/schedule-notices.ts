// The schedule notice job (issue #139, architecture.md §4 "Migrated: schedule change messages",
// ADR 0011 §3f). `schedule.notices` runs every minute. For every active tenant, as the system actor
// and in ONE transaction, app_schedule_notice_collect(now()) gathers the changes whose combining
// window has closed into notices and returns the students to tell; one student-kind
// `schedule_change` message per (notice, student) is filed with enqueueMessage (fan-out to the
// linked guardians, consent, quiet hours and rates are the worker's, as for every type). The
// notices and their messages commit together, so a failure files neither and the next run repeats
// the whole step. What a message says is computed when the worker picks it up (an undo cancels it).
// The job does nothing while FEATURE_SCHEDULE_MESSAGES is off. A failing tenant is reported by
// class name only and the next one runs. Returns counts only.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor, type RequestContext, type Tx } from "@/db";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { scheduleMessagesEnabled } from "@/lib/messaging/schedule-messages-flag";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type ScheduleNoticeTotals = { notices: number; messages: number };
const ZERO: ScheduleNoticeTotals = { notices: 0, messages: 0 };

type Collected = { notice_id: string; branch_id: string; student_id: string };

/**
 * The job's step inside an open system-actor transaction: gathers the closed windows and files
 * the messages. `messages` counts new rows (a repeat of the same notice and student files none).
 */
export async function collectScheduleNotices(
  tx: Tx,
  ctx: RequestContext,
  jobs?: JobSender,
  at?: Date,
): Promise<ScheduleNoticeTotals> {
  const rows = (await tx.execute(
    at
      ? sql`select notice_id::text, branch_id::text, student_id::text from app_schedule_notice_collect(${at.toISOString()}::timestamptz)`
      : sql`select notice_id::text, branch_id::text, student_id::text from app_schedule_notice_collect(now())`,
  )) as unknown as Collected[];
  let messages = 0;
  for (const r of rows) {
    const id = await enqueueMessage(
      tx,
      ctx,
      { type: "schedule_change", branchId: r.branch_id, studentId: r.student_id, recipient: { kind: "student" }, relatedId: r.notice_id },
      jobs,
    );
    if (id) messages += 1;
  }
  return { notices: new Set(rows.map((r) => r.notice_id)).size, messages };
}

/** One center in one transaction. Not active, or the flag off = nothing (zero). */
export async function scheduleNoticesTenant(
  tenantId: string,
  deps: { jobs: JobSender; db?: Db; enabled?: boolean; at?: Date },
): Promise<ScheduleNoticeTotals> {
  if (!(deps.enabled ?? scheduleMessagesEnabled())) return { ...ZERO };
  try {
    return await withSystemActor(tenantId, (tx, ctx) => collectScheduleNotices(tx, ctx, deps.jobs, deps.at), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function scheduleNoticesTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<ScheduleNoticeTotals>,
  enabled: boolean = scheduleMessagesEnabled(),
): Promise<ScheduleNoticeTotals> {
  const total = { ...ZERO };
  if (!enabled) return total;
  for (const tenantId of tenantIds) {
    try {
      const r = await one(tenantId);
      total.notices += r.notices;
      total.messages += r.messages;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
