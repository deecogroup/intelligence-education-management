// Sweeper of staff emails (issue #178, ADR 0011 §1, §8a), run by the `message.sweep` job next to
// the family messages: a due `queued` row whose job was lost gets a new one (the `stately` queue
// with the id as singleton key drops it when one is waiting); a row `sending` for longer than
// `messaging.send_unknown_after_minutes` becomes `failed` / `send_unknown` and is never re-sent.
// If the call reports later, the delivery handler records its outcome once.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor } from "@/db";
import { MESSAGE_SEND_UNKNOWN_DEFAULTS, MESSAGE_SEND_UNKNOWN_SETTING } from "@/db/schema";
import { SWEEP_BATCH } from "../queue/sweep";
import { staffMessagePayload } from "../queue/queues";
import type { StaffJobSender } from "./jobs";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

/** Sends a job for every due `queued` staff message of one tenant; returns how many. */
export async function sweepStaffMessages(
  tenantId: string,
  deps: { jobs: StaffJobSender; now?: () => Date; db?: Db; limit?: number },
): Promise<number> {
  const at = (deps.now ?? (() => new Date()))();
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const due = (await tx.execute(
          sql`select id from staff_message
               where status = 'queued' and send_after <= ${at.toISOString()}::timestamptz
               order by send_after, id
               limit ${deps.limit ?? SWEEP_BATCH}`,
        )) as unknown as { id: string }[];
        for (const r of due) await deps.jobs.sendStaffDeliver(tx, staffMessagePayload(tenantId, r.id));
        return due.length;
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return 0;
    throw e;
  }
}

/** Marks staff messages stuck in `sending` as `failed` / `send_unknown`; never re-sends. Returns how many. */
export async function markStaffSendUnknown(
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
          sql`update staff_message m set status = 'failed', last_error_code = 'send_unknown'
               where m.id in (
                 select id from staff_message
                  where status = 'sending'
                    and last_attempt_at <= ${at.toISOString()}::timestamptz
                        - make_interval(mins => app_setting_int(${MESSAGE_SEND_UNKNOWN_SETTING}, ${minutes}, ${min}, ${max}))
                  order by last_attempt_at, id
                  limit ${deps.limit ?? SWEEP_BATCH}
                  for update skip locked)
               returning m.id`,
        )) as unknown as { id: string }[];
        return stuck.length;
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return 0;
    throw e;
  }
}
