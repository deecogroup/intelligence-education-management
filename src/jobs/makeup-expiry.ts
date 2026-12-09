// The daily make-up credit expiry (issue #125, architecture.md §4 "Migrated: make-up credits from
// attendance"). For every active tenant, as the system actor: app_makeup_credit_expire_due()
// expires the available credits whose date has passed (a booked make-up is honoured), with one
// makeup_credit.expired audit entry per credit in the same transaction. Idempotent: a second run
// expires nothing. One tenant's failure does not stop the next (class name only is logged).
import { TenantNotActiveError, withSystemActor } from "@/db";
import { auditMakeupExpiry, runMakeupExpiry } from "@/features/makeup-credits/sync";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

/** Expires one tenant's due credits; returns how many. 0 for a tenant that is not active. */
export async function expireMakeupTenant(tenantId: string, deps: { db?: Db } = {}): Promise<number> {
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const expired = await runMakeupExpiry(tx);
        await auditMakeupExpiry(tx, expired, { actor: { type: "system" } });
        return expired.length;
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return 0;
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function expireMakeupTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  expireOne: (tenantId: string) => Promise<number> = (id) => expireMakeupTenant(id),
): Promise<number> {
  let total = 0;
  for (const tenantId of tenantIds) {
    try {
      total += await expireOne(tenantId);
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
