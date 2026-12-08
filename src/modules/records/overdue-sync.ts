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
 * Runs app_follow_up_overdue_sync(NULL) (today in the tenant time zone): opens a task for each
 * enrolment that became overdue and closes the open tasks of enrolments that are not overdue any
 * more (AC2, AC5). Returns the rows changed; the caller writes one audit entry per row.
 */
export async function syncOverdueFollowUps(tx: Tx): Promise<SyncedTask[]> {
  const rows = (await tx.execute(
    sql`select follow_up_task_id, enrolment_id, branch_id, change from app_follow_up_overdue_sync(null::date)`,
  )) as unknown as { follow_up_task_id: string; enrolment_id: string; branch_id: string; change: SyncChange }[];
  return rows.map((r) => ({ taskId: r.follow_up_task_id, enrolmentId: r.enrolment_id, branchId: r.branch_id, change: r.change }));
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
