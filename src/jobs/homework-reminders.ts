// The homework reminder job (issue #129, architecture.md §4 "Migrated: homework reminders",
// ADR 0011 §3j), run every five minutes. For every active tenant, as the system actor and in ONE
// transaction: the rows of app_homework_reminders_due(NULL) (ids, a date and a count; empty before
// the tenant's send time, when the type is off or once filed; occasion 'due_YYYYMMDD') are each
// filed with enqueueMessage as a student request (the family as the student chose) with no params
// and no sendAfter: the exercise list is read when the worker picks the message up, never stored.
// Idempotent: a second run files nothing (the message idempotency key). A failing tenant is
// reported by class name only and the next one runs. Returns counts only.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor, type RequestContext, type Tx } from "@/db";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type HomeworkReminderTotals = { due: number; filed: number };
const ZERO: HomeworkReminderTotals = { due: 0, filed: 0 };

type DueRow = {
  branch_id: string;
  student_id: string;
  exercise_id: string;
  occasion: string;
};

/** The job's step inside an open system-actor transaction. `filed` counts new rows only. */
export async function fileHomeworkReminders(tx: Tx, ctx: RequestContext, jobs?: JobSender): Promise<HomeworkReminderTotals> {
  const rows = (await tx.execute(
    sql`select branch_id::text, student_id::text, exercise_id::text, occasion from app_homework_reminders_due(null::timestamptz)`,
  )) as unknown as DueRow[];
  let filed = 0;
  for (const r of rows) {
    const id = await enqueueMessage(
      tx,
      ctx,
      {
        type: "homework_reminder",
        branchId: r.branch_id,
        studentId: r.student_id,
        recipient: { kind: "student" },
        relatedId: r.exercise_id,
        occasion: r.occasion,
      },
      jobs,
    );
    if (id) filed += 1;
  }
  return { due: rows.length, filed };
}

/** One center in one transaction. Not active = nothing (zero). */
export async function homeworkRemindersTenant(
  tenantId: string,
  deps: { jobs: JobSender; db?: Db },
): Promise<HomeworkReminderTotals> {
  try {
    return await withSystemActor(tenantId, (tx, ctx) => fileHomeworkReminders(tx, ctx, deps.jobs), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function homeworkRemindersTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<HomeworkReminderTotals>,
): Promise<HomeworkReminderTotals> {
  const total = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await one(tenantId);
      total.due += r.due;
      total.filed += r.filed;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
