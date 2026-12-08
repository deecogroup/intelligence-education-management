// The sweeper (issue #80, ADR 0011 §1): `message` is the record and pg-boss only the transport,
// so a due message whose job was lost (deleted, expired, a crash between commit and pickup) is
// given a new job. Runs per tenant as the system actor. The delivery queue's `stately` policy
// with the message id as key drops the new job when one is already waiting, so sweeping often
// costs nothing. Rows in `sending` are left alone: their outcome is unknown and resending could
// deliver twice (ADR 0011 §2).
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor } from "@/db";
import type { JobSender } from "./jobs";
import { deliverPayload } from "./queues";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export const SWEEP_BATCH = 500;

/** Sends a job for every due `queued` or `held_quiet_hours` message of one tenant; returns how many. */
export async function sweepTenant(
  tenantId: string,
  deps: { jobs: JobSender; now?: () => Date; db?: Db; limit?: number },
): Promise<number> {
  const at = (deps.now ?? (() => new Date()))();
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const due = (await tx.execute(
          sql`select id from message
               where status in ('queued', 'held_quiet_hours') and send_after <= ${at.toISOString()}::timestamptz
               order by send_after, id
               limit ${deps.limit ?? SWEEP_BATCH}`,
        )) as unknown as { id: string }[];
        for (const r of due) await deps.jobs.sendDeliver(tx, deliverPayload(tenantId, r.id));
        return due.length;
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return 0;
    throw e;
  }
}

/**
 * Sweeps every tenant in turn. One tenant's error (a broken row, a lost connection) must not stop
 * the sweep for the tenants after it: it is reported with the tenant id and the error's class
 * name only (the message may carry SQL values), and the next tenant is swept. Returns the number
 * of jobs sent in total.
 */
export async function sweepTenants(
  tenantIds: readonly string[],
  sweepOne: (tenantId: string) => Promise<number>,
  onError: (tenantId: string, errorName: string) => void,
): Promise<number> {
  let total = 0;
  for (const tenantId of tenantIds) {
    try {
      total += await sweepOne(tenantId);
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
