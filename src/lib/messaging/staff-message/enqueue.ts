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
// (requested_by = themselves). The owner cannot read the row back, so no id is returned for them
// beyond the one generated here, which is returned for both.
import { randomUUID } from "node:crypto";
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
