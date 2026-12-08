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
