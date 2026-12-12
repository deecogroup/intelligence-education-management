// The daily tuition reminder job (issue #119, architecture.md §4 "Migrated: payment reminders and
// overdue escalation", ADR 0011 §3g). For every active tenant, as the system actor and in ONE
// transaction: the rows of app_tuition_reminders_due(NULL) (today in the tenant time zone) are
// each filed with enqueueMessage as a student request (the family as the student chose), with the
// occasion the database computed and no params (the amount and date are computed when the worker
// picks the message up). Types switched off for the tenant are not listed by the database.
// Idempotent: a second run files nothing (the message idempotency key). A failing tenant is
// reported by class name only and the next one runs. Returns counts only.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor, type RequestContext, type Tx } from "@/db";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type TuitionReminderTotals = { due: number; filed: number };
const ZERO: TuitionReminderTotals = { due: 0, filed: 0 };

type DueRow = {
  message_type: "payment_reminder" | "overdue_reminder";
  enrolment_id: string;
  branch_id: string;
  student_id: string;
  occasion: string;
};

/** The job's step inside an open system-actor transaction. `filed` counts new rows only. */
export async function fileTuitionReminders(tx: Tx, ctx: RequestContext, jobs?: JobSender): Promise<TuitionReminderTotals> {
  const rows = (await tx.execute(
    sql`select message_type::text, enrolment_id::text, branch_id::text, student_id::text, occasion from app_tuition_reminders_due(null::date)`,
  )) as unknown as DueRow[];
  let filed = 0;
  for (const r of rows) {
    const id = await enqueueMessage(
      tx,
      ctx,
      {
        type: r.message_type,
        branchId: r.branch_id,
        studentId: r.student_id,
        recipient: { kind: "student" },
        relatedId: r.enrolment_id,
        occasion: r.occasion,
      },
      jobs,
    );
    if (id) filed += 1;
  }
  return { due: rows.length, filed };
}

/** One center in one transaction. Not active = nothing (zero). */
export async function tuitionRemindersTenant(
  tenantId: string,
  deps: { jobs: JobSender; db?: Db },
): Promise<TuitionReminderTotals> {
  try {
    return await withSystemActor(tenantId, (tx, ctx) => fileTuitionReminders(tx, ctx, deps.jobs), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function tuitionRemindersTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<TuitionReminderTotals>,
): Promise<TuitionReminderTotals> {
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
