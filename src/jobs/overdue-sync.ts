// The daily overdue sync (issue #118, architecture.md §4 "Migrated: refunds, transfers, pauses
// and follow-up tasks"). For every active tenant, as the system actor: app_follow_up_overdue_sync
// opens one follow-up task per enrolment that became overdue (assigned to the credited
// salesperson, else the branch manager) and closes the open tasks of enrolments that are not
// overdue any more; one audit entry per task created or closed. "Today" is the tenant's own
// calendar day (the sync is called with NULL), so tenants in another time zone are still
// handled correctly, only at the same clock time. The job is idempotent: a second run the same
// day changes nothing. One tenant's failure does not stop the next (class name only is logged).
import { TenantNotActiveError, withSystemActor } from "@/db";
import { auditEscalatedTasks, auditSyncedTasks, escalateOverdueFollowUps, syncOverdueFollowUps } from "@/modules/records/overdue-sync";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type OverdueSyncResult = { created: number; closed: number; escalated: number };

/** Syncs one tenant in one transaction (the sync and its audit entries commit together). */
export async function syncOverdueTenant(tenantId: string, deps: { db?: Db } = {}): Promise<OverdueSyncResult> {
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const changes = await syncOverdueFollowUps(tx);
        await auditSyncedTasks(tx, changes, { actor: { type: "system" } });
        // Issue #119: tasks overdue for N days go to the branch manager, with a bell notification.
        const escalated = await escalateOverdueFollowUps(tx);
        await auditEscalatedTasks(tx, escalated, { actor: { type: "system" } });
        return {
          escalated: escalated.length,
          created: changes.filter((c) => c.change === "created").length,
          closed: changes.filter((c) => c.change === "closed").length,
        };
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { created: 0, closed: 0, escalated: 0 };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function syncOverdueTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  syncOne: (tenantId: string) => Promise<OverdueSyncResult> = (id) => syncOverdueTenant(id),
): Promise<OverdueSyncResult> {
  const total: OverdueSyncResult = { created: 0, closed: 0, escalated: 0 };
  for (const tenantId of tenantIds) {
    try {
      const r = await syncOne(tenantId);
      total.created += r.created;
      total.closed += r.closed;
      total.escalated += r.escalated;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
