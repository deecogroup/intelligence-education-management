// The renewal sync call and its audit mapping (issue #127). No "server-only" marker: the daily job
// (src/jobs/renewal-sync.ts, run by tsx outside Next) and a manager's "sync now" share this file,
// like src/modules/records/overdue-sync.ts. app_renewal_sync (migration 0063) creates the due
// renewals and their tasks, closes, reopens and renews them; it returns ids and the change only.
import { sql } from "drizzle-orm";
import { and, eq, inArray } from "drizzle-orm";
import { followUpTask, renewal, type Tx } from "@/db";
import { writeAudit } from "@/lib/audit/write";
import type { AuditActor, AuditRequest } from "@/lib/audit/write";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import type { RenewalSyncChange, RenewalSyncCounts, SyncedRenewal } from "./types";

/**
 * Runs app_renewal_sync(NULL) (today in the tenant time zone). As the system actor it covers every
 * branch; as the owner or a branch manager, their branches. Returns the rows changed; the caller
 * writes one audit entry per row (auditRenewalSync) in the same transaction.
 */
export async function runRenewalSync(tx: Tx): Promise<SyncedRenewal[]> {
  const rows = (await tx.execute(
    sql`select renewal_id, follow_up_task_id, enrolment_id, branch_id, change from app_renewal_sync(null::date)`,
  )) as unknown as { renewal_id: string; follow_up_task_id: string | null; enrolment_id: string; branch_id: string; change: RenewalSyncChange }[];
  return rows.map((r) => ({
    renewalId: r.renewal_id,
    taskId: r.follow_up_task_id,
    enrolmentId: r.enrolment_id,
    branchId: r.branch_id,
    change: r.change,
  }));
}

export function countRenewalSync(changes: readonly SyncedRenewal[]): RenewalSyncCounts {
  const n = (c: RenewalSyncChange) => changes.filter((x) => x.change === c).length;
  return { created: n("created"), renewed: n("renewed"), reopened: n("reopened"), closed: n("closed"), tasks: n("task") };
}

/**
 * One audit entry per row the sync changed (architecture.md §4, #127): `renewal.created`,
 * `renewal.renewed` (automatic), `renewal.reopened` (automatic, from renewed), `renewal.closed`,
 * and `follow_up_task.created` (kind renewal) for a new task. Counts, ids and codes only. Call in
 * the transaction that ran the sync.
 */
export async function auditRenewalSync(
  tx: Tx,
  changes: readonly SyncedRenewal[],
  opts: { actor?: AuditActor; request?: AuditRequest } = {},
): Promise<void> {
  const renewalIds = [...new Set(changes.filter((c) => c.change === "created" || c.change === "renewed").map((c) => c.renewalId))];
  const taskIds = changes.filter((c) => c.change === "task" && c.taskId).map((c) => c.taskId!);
  const renewals = renewalIds.length ? await tx.select().from(renewal).where(and(eq(renewal.tenantId, sql`app_current_tenant_id()`), inArray(renewal.id, renewalIds))) : [];
  const tasks = taskIds.length ? await tx.select().from(followUpTask).where(and(eq(followUpTask.tenantId, sql`app_current_tenant_id()`), inArray(followUpTask.id, taskIds))) : [];
  const renewalById = new Map(renewals.map((r) => [r.id, r]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  const base = { actor: opts.actor, request: opts.request };

  for (const c of changes) {
    if (c.change === "task") {
      const t = c.taskId ? taskById.get(c.taskId) : undefined;
      if (!c.taskId) continue;
      await writeAudit(tx, {
        action: "follow_up_task.created",
        entityType: "follow_up_task",
        entityId: c.taskId,
        branchId: c.branchId,
        ...base,
        metadata: { enrolmentId: c.enrolmentId, kind: "renewal", assignedUserId: t?.assignedUserId ?? null, dueOn: t?.dueOn },
      });
      continue;
    }
    const r = renewalById.get(c.renewalId);
    const entry = { entityType: "renewal" as const, entityId: c.renewalId, branchId: c.branchId, ...base };
    if (c.change === "created") {
      if (!r) continue;
      await writeAudit(tx, {
        action: "renewal.created",
        ...entry,
        metadata: {
          enrolmentId: c.enrolmentId,
          dueOn: r.dueOn,
          dueReason: r.dueReason,
          salespersonUserId: r.salespersonUserId,
          nextCourseId: r.nextCourseId,
        },
      });
    } else if (c.change === "renewed") {
      if (!r?.renewedEnrolmentId) continue;
      await writeAudit(tx, {
        action: "renewal.renewed",
        ...entry,
        metadata: { enrolmentId: c.enrolmentId, renewedEnrolmentId: r.renewedEnrolmentId, automatic: true },
      });
    } else if (c.change === "reopened") {
      await writeAudit(tx, {
        action: "renewal.reopened",
        ...entry,
        metadata: { enrolmentId: c.enrolmentId, fromStatus: "renewed", automatic: true, detachedEnrolmentId: null },
      });
    } else {
      await writeAudit(tx, { action: "renewal.closed", ...entry, metadata: { enrolmentId: c.enrolmentId } });
    }
  }
}

/**
 * A manager's "sync now" (owner or branch manager; the database also refuses sales, 42501
 * `renewal_sync_role`): today only, their branches only. Run it in its own transaction, after a
 * rule is saved, so newly reached enrolments appear at once; its failure does not undo the rule.
 */
export async function syncRenewalsNow(deps: { tx: Tx; request?: AuditRequest }, ctx: PermissionContext): Promise<RenewalSyncCounts> {
  authorize(ctx, "write", "renewal_management", null, { entity: { type: "tenant" } });
  const changes = await runRenewalSync(deps.tx);
  await auditRenewalSync(deps.tx, changes, { request: deps.request });
  return countRenewalSync(changes);
}
