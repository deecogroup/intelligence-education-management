// The commission accrual job (issue #117 AC4, #152; architecture.md §4 "Migrated: referrals,
// vouchers, discount requests, targets and commission"). For every active tenant, as the system
// actor, app_commission_accrue_pending turns pending accrual requests (written by the payment,
// void and refund functions) into commission lines: one per payment for the credited
// salesperson, a mirror line per void, a share per refund. The rule lives in SQL; this file only
// runs it per tenant. Idempotent: a done request is never handled again, and the lines' unique
// keys make a repeat a no-op. One tenant's failure does not stop the next; what is logged is the
// tenant id, the error class, SQLSTATE, constraint and the failing request's id and seq (from
// app_commission_accrue_pending's re-raised message), never the error text, which may carry
// figures. Returns counts only: no amounts leave the database here.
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

const REQUEST_RE = /^commission accrual request ([0-9a-f-]{36}) \(seq (\d+)\) failed$/;

/**
 * A log-safe summary of a failure: the error class, then SQLSTATE, constraint and the failing
 * request (id and seq) when the database error carries them. Walks `cause` (drizzle wraps the
 * driver's error). Never the message text or detail of any other error.
 */
export function describeAccrualError(e: unknown): string {
  const parts = [e instanceof Error ? e.constructor.name : typeof e];
  let cur: unknown = e;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    const err = cur as { code?: unknown; constraint_name?: unknown; message?: unknown; cause?: unknown };
    if (typeof err.code === "string" && /^[0-9A-Z]{5}$/.test(err.code)) {
      parts.push(`sqlstate=${err.code}`);
      if (typeof err.constraint_name === "string" && /^[a-z0-9_]{1,63}$/.test(err.constraint_name)) {
        parts.push(`constraint=${err.constraint_name}`);
      }
      const m = typeof err.message === "string" ? REQUEST_RE.exec(err.message) : null;
      if (m) parts.push(`request=${m[1]}`, `seq=${m[2]}`);
      break;
    }
    cur = err.cause;
  }
  return parts.join(" ");
}

/** Every tenant in turn; a failing tenant is reported (describeAccrualError) and the next one runs. */
export async function accrueCommissionTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, error: string) => void,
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
      onError(tenantId, describeAccrualError(e));
    }
  }
  return total;
}
