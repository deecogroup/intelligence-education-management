// The sweeper (issue #80, ADR 0011 §1): `message` is the record and pg-boss only the transport,
// so a due message whose job was lost (deleted, expired, a crash between commit and pickup) is
// given a new job. Runs per tenant as the system actor. The delivery queue's `stately` policy
// with the message id as key drops the new job when one is already waiting, so sweeping often
// costs nothing. Rows in `sending` are never re-sent: their outcome is unknown and resending
// could deliver twice (ADR 0011 §2). Once a row has been `sending` longer than the tenant setting
// `messaging.send_unknown_after_minutes` (the worker stopped during the channel call), the sweeper
// marks it `failed` / `send_unknown` and audits it (`message.send_unknown`), so the owner sees it
// in the log (markSendUnknown, 0045, ADR 0011 §8a, defaults row 106).
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor } from "@/db";
import { MESSAGE_SEND_UNKNOWN_DEFAULTS, MESSAGE_SEND_UNKNOWN_SETTING } from "@/db/schema";
import type { MessageChannelName } from "@/lib/messaging/one-time-code/types";
import { writeAudit } from "@/lib/audit/write";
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
 * Marks the tenant's rows that have been `sending` for longer than
 * `messaging.send_unknown_after_minutes` (default 10, 5 to 1440) as `failed` / `send_unknown`,
 * with one `message.send_unknown` audit entry each, in one transaction; returns how many. Never
 * re-sends. Rows whose worker still holds the lock (a call reporting right now) are skipped and
 * looked at in the next sweep. If the call reports later after all, the worker records its
 * outcome on the row (message_guard admits that one change). A setting out of range raises
 * (22023) and is reported like any other tenant error by sweepTenants.
 */
export async function markSendUnknown(
  tenantId: string,
  deps: { now?: () => Date; db?: Db; limit?: number },
): Promise<number> {
  const at = (deps.now ?? (() => new Date()))();
  const { minutes, min, max } = MESSAGE_SEND_UNKNOWN_DEFAULTS;
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const stuck = (await tx.execute(
          sql`update message m set status = 'failed', last_error_code = 'send_unknown'
               where m.id in (
                 select id from message
                  where status = 'sending'
                    and last_attempt_at <= ${at.toISOString()}::timestamptz
                        - make_interval(mins => app_setting_int(${MESSAGE_SEND_UNKNOWN_SETTING}, ${minutes}, ${min}, ${max}))
                  order by last_attempt_at, id
                  limit ${deps.limit ?? SWEEP_BATCH}
                  for update skip locked)
               returning m.id, m.branch_id, m.channel, m.attempts`,
        )) as unknown as { id: string; branch_id: string; channel: MessageChannelName; attempts: number }[];
        for (const r of stuck) {
          await writeAudit(tx, {
            action: "message.send_unknown",
            entityType: "message",
            entityId: r.id,
            branchId: r.branch_id,
            actor: { type: "system" },
            metadata: { channel: r.channel, attempt: r.attempts },
          });
        }
        return stuck.length;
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
