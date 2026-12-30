// enqueueStaffMessage: how a story asks for an email to a staff login (issue #178, ADR 0011 §9).
//
//   await withTenant(ctx, async (tx) => {
//     ...create the invited login...
//     await enqueueStaffMessage(tx, ctx, { type: "staff_invitation", userId });
//   });
//
// The row and its job commit or roll back together. The row holds ids only: the address is read
// by the worker at send time and the link is minted then. Who may enqueue (also enforced by the
// staff_message insert policy): the `system` actor any type; the owner an invitation request
// (requested_by = themselves). The id is generated here and returned for both; the owner could
// read the row (staff_message_select) but does not need to.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { actorTypeOf, staffMessage, type RequestContext, type StaffMessageType, type Tx } from "@/db";
import { staffMessagePayload } from "../queue/queues";
import { appStaffJobSender, type StaffJobSender } from "./jobs";

export type EnqueueStaffMessageInput = {
  type: StaffMessageType;
  /** The login that receives the email. */
  userId: string;
  sendAfter?: Date;
};

export class StaffEnqueueRefusedError extends Error {
  constructor(readonly reason: "actor_not_allowed" | "type_not_allowed") {
    super(`enqueueStaffMessage refused: ${reason}`);
    this.name = "StaffEnqueueRefusedError";
  }
}

/** Files one staff message and its delivery job in `tx` (which must run with `ctx`); returns its id. */
export async function enqueueStaffMessage(
  tx: Tx,
  ctx: RequestContext,
  input: EnqueueStaffMessageInput,
  jobs?: StaffJobSender,
): Promise<string> {
  const actor = actorTypeOf(ctx);
  if (actor !== "user" && actor !== "system") throw new StaffEnqueueRefusedError("actor_not_allowed");
  const staff = actor === "user" ? (ctx as Extract<RequestContext, { role: string }>) : null;
  if (staff && (staff.role !== "owner" || input.type !== "staff_invitation")) {
    throw new StaffEnqueueRefusedError(staff.role !== "owner" ? "actor_not_allowed" : "type_not_allowed");
  }
  const sender = jobs ?? appStaffJobSender();
  const id = randomUUID();
  await tx.insert(staffMessage).values({
    id,
    tenantId: ctx.tenantId,
    messageType: input.type,
    userId: input.userId,
    requestedBy: staff ? staff.userId : null,
    ...(input.sendAfter ? { sendAfter: input.sendAfter } : {}),
  });
  await sender.sendStaffDeliver(tx, staffMessagePayload(ctx.tenantId, id), input.sendAfter);
  return id;
}

/**
 * Files the weekly summary of `weekStart` (a Monday) for every active owner that has none for it yet, with one delivery job
 * each (issue #162, ADR 0023 §3). The system actor only (staff_message_insert). `ON CONFLICT DO NOTHING` on
 * `staff_message_tenant_user_period_key` makes a second run, two workers, or a changed sending day file nothing twice, and a
 * job is sent only for a row really inserted. Returns how many rows were new. Row and jobs share `tx`.
 */
export async function enqueueOwnerWeeklySummaries(
  tx: Tx,
  p: { tenantId: string; weekStart: string },
  jobs?: StaffJobSender,
): Promise<number> {
  const sender = jobs ?? appStaffJobSender();
  const owners = (await tx.execute(
    sql`select id::text as id from app_user
         where tenant_id = ${p.tenantId}::uuid and role = 'owner' and status = 'active' order by id`,
  )) as unknown as { id: string }[];
  let filed = 0;
  for (const owner of owners) {
    const id = randomUUID();
    const inserted = await tx
      .insert(staffMessage)
      .values({ id, tenantId: p.tenantId, messageType: "owner_weekly_summary", userId: owner.id, periodStart: p.weekStart })
      .onConflictDoNothing()
      .returning({ id: staffMessage.id });
    if (inserted.length === 0) continue;
    await sender.sendStaffDeliver(tx, staffMessagePayload(p.tenantId, id));
    filed += 1;
  }
  return filed;
}
