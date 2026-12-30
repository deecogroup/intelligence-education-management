// The two jobs of Zalo linking (issue #137, ADR 0029 §7), as the system actor, one transaction per active tenant.
//
// `zalo.invites`, every ten minutes while FEATURE_ZALO_LINKING is on: each parent listed by app_zalo_invites_due()
// (consent recorded in the last two days, not linked, never invited) gets one `zalo_follow_invite` request, about the
// child whose consent was recorded, with no requesting user. An advisory lock per center, held from the list to the
// filing, keeps two runs from inviting one parent twice. A parent has ONE invitation, so with the real Zalo channel
// nothing is filed while it would certainly fail: no active login, or a text without a Zalo template id.
//
// `zalo.code_cleanup`, daily whatever the switch says: deletes link codes made over 30 days ago.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor, type RequestContext, type Tx } from "@/db";
import { env } from "@/lib/env";
import type { QueueChannel } from "@/lib/messaging/queue/channels";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { deleteOldLinkCodes, listZaloInvitesDue } from "@/lib/messaging/zalo-link/links";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type ZaloInviteTotals = { due: number; filed: number };
const ZERO: ZaloInviteTotals = { due: 0, filed: 0 };

export const zaloInvitesJobEnabled = (config: { FEATURE_ZALO_LINKING: "on" | "off" } = env()) =>
  config.FEATURE_ZALO_LINKING === "on";

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

/** Whether the real Zalo channel can send an invitation: the login is active and the text in use has a template id. */
async function realZaloReady(tx: Tx): Promise<boolean> {
  const [r] = await rows<{ ready: boolean }>(
    tx,
    sql`select exists (select 1 from message_channel_credential where channel = 'zalo' and status = 'active')
           and coalesce((select zalo_template_id is not null from (
                 select zalo_template_id, 0 as rank from message_template
                  where message_type = 'zalo_follow_invite' and channel = 'zalo' and active
                 union all
                 select zalo_template_id, 1 from message_template_default
                  where message_type = 'zalo_follow_invite' and channel = 'zalo' and active
               ) t order by rank limit 1), false) as ready`,
  );
  return r?.ready === true;
}

/** The job's step inside an open system-actor transaction. `channels`: the worker's. */
export async function fileZaloInvites(
  tx: Tx,
  ctx: RequestContext,
  deps: { channels: readonly QueueChannel[]; jobs?: JobSender },
): Promise<ZaloInviteTotals> {
  const [lock] = await rows<{ locked: boolean }>(
    tx,
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`zalo_invites:${ctx.tenantId}`}, 0)) as locked`,
  );
  if (!lock?.locked) return { ...ZERO };
  const zalo = deps.channels.find((c) => c.route === "zalo");
  // No Zalo channel at all, or a real one that cannot send yet: the one invitation is not used up.
  if (!zalo || (zalo.name === "zalo" && !(await realZaloReady(tx)))) return { ...ZERO };
  const due = await listZaloInvitesDue(tx);
  let filed = 0;
  for (const d of due) {
    const id = await enqueueMessage(
      tx,
      ctx,
      {
        type: "zalo_follow_invite",
        branchId: d.branchId,
        studentId: d.studentId,
        recipient: { kind: "guardian", guardianId: d.guardianId },
        relatedId: d.studentId,
      },
      deps.jobs,
    );
    if (id) filed += 1;
  }
  return { due: due.length, filed };
}

/** One center in one transaction. Not active = nothing (zero). */
export async function zaloInvitesTenant(
  tenantId: string,
  deps: { channels: readonly QueueChannel[]; jobs: JobSender; db?: Db },
): Promise<ZaloInviteTotals> {
  try {
    return await withSystemActor(tenantId, (tx, ctx) => fileZaloInvites(tx, ctx, deps), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

/** Every tenant in turn; a failing tenant is reported (class name only) and the next one runs. */
export async function zaloInvitesTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<ZaloInviteTotals>,
): Promise<ZaloInviteTotals> {
  const total = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await one(tenantId);
      total.due += r.due;
      total.filed += r.filed;
    } catch (e) {
      onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}

/** Deletes every active center's old link codes; returns how many went. */
export async function zaloCodeCleanupTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, errorName: string) => void,
  one: (tenantId: string) => Promise<number> = (tenantId) => withSystemActor(tenantId, (tx) => deleteOldLinkCodes(tx)),
): Promise<number> {
  let total = 0;
  for (const tenantId of tenantIds) {
    try {
      total += await one(tenantId);
    } catch (e) {
      if (!(e instanceof TenantNotActiveError)) onError(tenantId, e instanceof Error ? e.constructor.name : typeof e);
    }
  }
  return total;
}
