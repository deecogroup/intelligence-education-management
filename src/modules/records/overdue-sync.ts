// The overdue sync call (issue #118). No "server-only" marker: the daily job (src/jobs, run by tsx
// outside Next) imports this file, like the message worker imports the audit writer.
import { sql } from "drizzle-orm";
import { inArray } from "drizzle-orm";
import { followUpTask, type Tx } from "@/db";
import { writeAudit } from "@/lib/audit/write";
import type { AuditActor, AuditRequest } from "@/lib/audit/write";

export type SyncChange = "created" | "closed";
export type SyncedTask = { taskId: string; enrolmentId: string; branchId: string; change: SyncChange };

/**
 * Runs app_follow_up_overdue_sync(NULL) (today in the tenant time zone): the full reconciler of
 * the daily job. Repairs any stored overdue state that differs from the money rule, opens a task
 * for each enrolment that became overdue and closes the open tasks of enrolments that are not
 * overdue any more (AC2, AC5). Returns the rows changed; the caller writes one audit entry per row.
 */
export async function syncOverdueFollowUps(tx: Tx): Promise<SyncedTask[]> {
  const rows = (await tx.execute(
    sql`select follow_up_task_id, enrolment_id, branch_id, change from app_follow_up_overdue_sync(null::date)`,
  )) as unknown as { follow_up_task_id: string; enrolment_id: string; branch_id: string; change: SyncChange }[];
  return rows.map((r) => ({ taskId: r.follow_up_task_id, enrolmentId: r.enrolment_id, branchId: r.branch_id, change: r.change }));
}

/**
 * Runs app_follow_up_overdue_sync_enrolments(ids) (#257): the same rules for the given enrolments
 * only, as of today, with no scan and no tenant-wide lock (it waits only for these enrolments'
 * money locks, which a payment command in the same transaction already holds). For a signed-in
 * owner, branch manager, accountant or salesperson (others: 42501) or the system actor; ids
 * outside the caller's branches or tuition rights are ignored. Up to 1000 ids per call (chunked
 * here). Returns the rows changed; the caller writes one audit entry per row (auditSyncedTasks).
 */
export async function syncOverdueFollowUpsFor(tx: Tx, enrolmentIds: readonly string[]): Promise<SyncedTask[]> {
  const ids = [...new Set(enrolmentIds.map((id) => id.toLowerCase()))].sort();
  const out: SyncedTask[] = [];
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const rows = (await tx.execute(
      sql`select follow_up_task_id, enrolment_id, branch_id, change
            from app_follow_up_overdue_sync_enrolments(array[${sql.join(chunk.map((id) => sql`${id}`), sql`, `)}]::uuid[])`,
    )) as unknown as { follow_up_task_id: string; enrolment_id: string; branch_id: string; change: SyncChange }[];
    for (const r of rows) out.push({ taskId: r.follow_up_task_id, enrolmentId: r.enrolment_id, branchId: r.branch_id, change: r.change });
  }
  return out;
}

/**
 * One audit entry per task the sync changed: `follow_up_task.created` (with who it went to, when
 * it is due and the oldest unpaid due date) or `follow_up_task.closed` (automatic: nothing is
 * overdue any more). Entity = the task, branch = its branch (tuition-restricted entries).
 * Call in the transaction that ran the sync.
 */
export async function auditSyncedTasks(
  tx: Tx,
  changes: readonly SyncedTask[],
  opts: { actor?: AuditActor; request?: AuditRequest } = {},
): Promise<void> {
  const createdIds = changes.filter((c) => c.change === "created").map((c) => c.taskId);
  const tasks = createdIds.length ? await tx.select().from(followUpTask).where(inArray(followUpTask.id, createdIds)) : [];
  const byId = new Map(tasks.map((t) => [t.id, t]));
  for (const c of changes) {
    if (c.change === "closed") {
      await writeAudit(tx, {
        action: "follow_up_task.closed",
        entityType: "follow_up_task",
        entityId: c.taskId,
        branchId: c.branchId,
        actor: opts.actor,
        request: opts.request,
        metadata: { enrolmentId: c.enrolmentId, kind: "overdue", automatic: true },
      });
      continue;
    }
    const t = byId.get(c.taskId);
    await writeAudit(tx, {
      action: "follow_up_task.created",
      entityType: "follow_up_task",
      entityId: c.taskId,
      branchId: c.branchId,
      actor: opts.actor,
      request: opts.request,
      metadata: {
        enrolmentId: c.enrolmentId,
        kind: "overdue",
        assignedUserId: t?.assignedUserId ?? null,
        dueOn: t?.dueOn,
        overdueSince: t?.overdueSince ?? undefined,
      },
    });
  }
}

export type EscalatedTask = {
  taskId: string;
  enrolmentId: string;
  branchId: string;
  previousUserId: string | null;
  assignedUserId: string;
  overdueSince: string;
};

/**
 * Runs app_follow_up_overdue_escalate(NULL) (issue #119, system actor only): open overdue tasks
 * overdue for `payments.overdue_escalate_days` (default 7) are reassigned to the branch manager
 * (else the owner) and the new assignee gets an in-app notification. Once per task. `asOf` (a
 * yyyy-mm-dd day) is for tests that fake the clock; the job passes none (today in the tenant time
 * zone). Returns the rows changed; the caller writes one audit entry per row (auditEscalatedTasks).
 */
export async function escalateOverdueFollowUps(tx: Tx, asOf?: string): Promise<EscalatedTask[]> {
  const rows = (await tx.execute(
    sql`select follow_up_task_id::text, enrolment_id::text, branch_id::text, previous_user_id::text,
               assigned_user_id::text, overdue_since::text
          from app_follow_up_overdue_escalate(${asOf ?? null}::date)`,
  )) as unknown as {
    follow_up_task_id: string;
    enrolment_id: string;
    branch_id: string;
    previous_user_id: string | null;
    assigned_user_id: string;
    overdue_since: string;
  }[];
  return rows.map((r) => ({
    taskId: r.follow_up_task_id,
    enrolmentId: r.enrolment_id,
    branchId: r.branch_id,
    previousUserId: r.previous_user_id,
    assignedUserId: r.assigned_user_id,
    overdueSince: r.overdue_since,
  }));
}

/** One `follow_up_task.escalated` audit entry per escalated task (entity = the task, branch = its branch). */
export async function auditEscalatedTasks(
  tx: Tx,
  tasks: readonly EscalatedTask[],
  opts: { actor?: AuditActor; request?: AuditRequest } = {},
): Promise<void> {
  for (const t of tasks) {
    await writeAudit(tx, {
      action: "follow_up_task.escalated",
      entityType: "follow_up_task",
      entityId: t.taskId,
      branchId: t.branchId,
      actor: opts.actor,
      request: opts.request,
      metadata: {
        enrolmentId: t.enrolmentId,
        previousUserId: t.previousUserId,
        assignedUserId: t.assignedUserId,
        overdueSince: t.overdueSince,
      },
    });
  }
}
