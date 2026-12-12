// The daily renewal reminder job (issue #128, architecture.md §4 "Migrated: renewal reminders",
// ADR 0011 §3h). For every active tenant, as the system actor and in ONE transaction: the rows of
// app_renewal_reminders_due(NULL) (today in the tenant time zone; ids and the occasion 'd<days>')
// are each filed with enqueueMessage as a student request (the family as the student chose) with
// no params: the price and offer dates are computed when the worker picks the message up, never
// stored.
// Idempotent: a second run files nothing (the message idempotency key). A failing tenant is
// reported by class name only and the next one runs. Returns counts only.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor, type RequestContext, type Tx } from "@/db";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type RenewalReminderTotals = { due: number; filed: number };
const ZERO: RenewalReminderTotals = { due: 0, filed: 0 };

type DueRow = {
  renewal_id: string;
  enrolment_id: string;
  branch_id: string;
  student_id: string;
  occasion: string;
};

/** The job's step inside an open system-actor transaction. `filed` counts new rows only. */
export async function fileRenewalReminders(tx: Tx, ctx: RequestContext, jobs?: JobSender): Promise<RenewalReminderTotals> {
  const rows = (await tx.execute(
    sql`select renewal_id::text, enrolment_id::text, branch_id::text, student_id::text, occasion from app_renewal_reminders_due(null::date)`,
  )) as unknown as DueRow[];
  let filed = 0;
  for (const r of rows) {
    const id = await enqueueMessage(
      tx,
      ctx,
      {
        type: "renewal_reminder",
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
export async function renewalRemindersTenant(
  tenantId: string,
  deps: { jobs: JobSender; db?: Db },
): Promise<RenewalReminderTotals> {
  try {
    return await withSystemActor(tenantId, (tx, ctx) => fileRenewalReminders(tx, ctx, deps.jobs), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function renewalRemindersTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<RenewalReminderTotals>,
): Promise<RenewalReminderTotals> {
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
