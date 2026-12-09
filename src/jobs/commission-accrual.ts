// The commission accrual job (issue #117 AC4, #152; architecture.md §4 "Migrated: referrals,
// vouchers, discount requests, targets and commission"). For every active tenant, as the system
// actor, app_commission_accrue_pending turns pending accrual requests (written by the payment,
// void and refund functions) into commission lines: one per payment for the credited
// salesperson, a mirror line per void, a share per refund. The rule lives in SQL; this file only
// runs it per tenant. Idempotent: a done request is never handled again, and the lines' unique
// keys make a repeat a no-op. One tenant's failure does not stop the next (class name only is
// logged). Returns counts only: no amounts leave the database here.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor } from "@/db";
import { COMMISSION_ACCRUAL_BATCH } from "@/lib/messaging/queue/queues";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type CommissionAccrualResult = { handled: number; accrued: number; unassigned: number };

/** Accrues one tenant's pending requests (up to the batch size) in one transaction. */
export async function accrueCommissionTenant(
  tenantId: string,
  deps: { db?: Db; batch?: number } = {},
): Promise<CommissionAccrualResult> {
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const rows = (await tx.execute(
          sql`select outcome from app_commission_accrue_pending(${deps.batch ?? COMMISSION_ACCRUAL_BATCH}::integer)`,
        )) as unknown as { outcome: string }[];
        return {
          handled: rows.length,
          accrued: rows.filter((r) => r.outcome === "accrued").length,
          unassigned: rows.filter((r) => r.outcome === "no_salesperson").length,
        };
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { handled: 0, accrued: 0, unassigned: 0 };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function accrueCommissionTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  accrueOne: (tenantId: string) => Promise<CommissionAccrualResult> = (id) => accrueCommissionTenant(id),
): Promise<CommissionAccrualResult> {
  const total: CommissionAccrualResult = { handled: 0, accrued: 0, unassigned: 0 };
  for (const tenantId of tenantIds) {
    try {
      const r = await accrueOne(tenantId);
      total.handled += r.handled;
      total.accrued += r.accrued;
      total.unassigned += r.unassigned;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
