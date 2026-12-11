// The daily renewal sync (issue #127, architecture.md §4 "Migrated: renewal list and renewal
// rules"). For every active tenant, as the system actor: app_renewal_sync(NULL) creates a due
// renewal for each active enrolment that reached its course's rule (days before the end date or
// sessions left), with a follow-up task for the credited salesperson, closes the renewals of
// cancelled or transferred enrolments, reopens those whose renewing enrolment was cancelled and
// marks renewed the ones a later enrolment already covers. One audit entry per row changed, in the
// same transaction. "Today" is the tenant's own calendar day (the sync is called with NULL).
// Idempotent: a second run the same day changes nothing. One tenant's failure does not stop the
// next (class name only is logged).
import { TenantNotActiveError, withSystemActor } from "@/db";
import { auditRenewalSync, countRenewalSync, runRenewalSync } from "@/features/renewals/sync";
import type { RenewalSyncCounts } from "@/features/renewals/types";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

const ZERO: RenewalSyncCounts = { created: 0, renewed: 0, reopened: 0, closed: 0, tasks: 0 };

/** Syncs one tenant in one transaction (the sync and its audit entries commit together). */
export async function syncRenewalTenant(tenantId: string, deps: { db?: Db } = {}): Promise<RenewalSyncCounts> {
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const changes = await runRenewalSync(tx);
        await auditRenewalSync(tx, changes, { actor: { type: "system" } });
        return countRenewalSync(changes);
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function syncRenewalTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  syncOne: (tenantId: string) => Promise<RenewalSyncCounts> = (id) => syncRenewalTenant(id),
): Promise<RenewalSyncCounts> {
  const total: RenewalSyncCounts = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await syncOne(tenantId);
      for (const k of Object.keys(total) as (keyof RenewalSyncCounts)[]) total[k] += r[k];
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
