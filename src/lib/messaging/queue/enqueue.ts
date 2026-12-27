// enqueueMessage: how slice code asks for a family message (issue #80 AC1, AC6; ADR 0011 §3).
//
// Call it inside the transaction that saves the record the message is about (attendance,
// lesson report, absence report...), with that transaction's context:
//
//   await withTenant(ctx, async (tx) => {
//     ...save attendance...
//     await enqueueMessage(tx, ctx, {
//       type: "absent_notice",
//       branchId: session.branchId,         // the branch of the related record
//       studentId,
//       recipient: { kind: "student" },     // a teacher: always the student, see below
//       relatedId: session.id,              // a class_session for absent_notice
//     });
//   });
//
// - The row and its delivery job commit or roll back with the caller's work.
// - Idempotent (#80 AC6): the same related record, type, recipient and occasion give one
//   message, so saving attendance twice sends one notice.
// - Staff (signed-in users) only file a request: no params, no text, and no occasion except a
//   trial_confirmation's booking (trialBookingOccasion, #313, checked by the database); the worker
//   derives every value from the related record. Which roles may trigger which type:
//   MESSAGE_TYPES_BY_ROLE (also enforced by the database). Staff cannot read the row back.
// - Recipient `{ kind: "student" }` means "this student's family, as the student chose"
//   (student.message_recipient): the worker fans it out to the linked guardians (ADR 0011 §3a).
//   A teacher's context sees no family links, so teachers always use it (#94, #98: the absent
//   notice and lesson report messages). `{ kind: "guardian", guardianId }` targets one guardian
//   and needs a role that sees family records (owner, branch manager, accountant, sales) or a
//   system job.
// - System jobs (reminders) may set `occasion` (e.g. `d14`, `d7`) and `params` (values they
//   computed, e.g. an amount due), and get the new message id back (null when it existed).
import { randomUUID } from "node:crypto";
import {
  MESSAGE_RELATED_TYPE_OF,
  MESSAGE_TYPES_BY_ROLE,
  actorTypeOf,
  message,
  type MessageType,
  type RequestContext,
  type Tx,
} from "@/db";
import { appJobSender, type JobSender } from "./jobs";
import { deliverPayload } from "./queues";

export type EnqueueRecipient = { kind: "student" } | { kind: "guardian"; guardianId: string };

export type EnqueueMessageInput = {
  type: MessageType;
  /** Branch of the related record (the session's class, the enrolment); the student's for a consent request. */
  branchId: string;
  studentId: string;
  recipient: EnqueueRecipient;
  /** Id of the record the message is about; its kind is MESSAGE_RELATED_TYPE_OF[type]. */
  relatedId: string;
  /** Tells repeated messages about one record apart (`d14`, `d7`). System jobs only, except trialBookingOccasion(). */
  occasion?: string;
  /** System jobs only: template values the job computed (strings, named as in params.ts). */
  params?: Record<string, string>;
  /** Earliest send time (scheduling a message later). */
  sendAfter?: Date;
};

/**
 * The occasion of a `trial_confirmation`: the trial place it confirms (its id as 32 hex digits). A
 * trial booked again after a cancel is a new place, so the family gets a new confirmation (#313).
 */
export const trialBookingOccasion = (placeId: string): string => placeId.toLowerCase().replaceAll("-", "");

export class EnqueueRefusedError extends Error {
  constructor(
    readonly reason: "actor_not_allowed" | "type_not_allowed" | "guardian_recipient_not_allowed" | "system_only_fields",
  ) {
    super(`enqueueMessage refused: ${reason}`);
    this.name = "EnqueueRefusedError";
  }
}

/**
 * Files one message and its delivery job in `tx` (which must run with `ctx`). Throws
 * EnqueueRefusedError before touching the database when the actor may not file it; the
 * database's message_insert policy checks the same and more (branch, recipient, related record).
 * Returns the message id for a system job (null when an identical message existed); null for
 * staff, who cannot read the row back.
 */
export async function enqueueMessage(
  tx: Tx,
  ctx: RequestContext,
  input: EnqueueMessageInput,
  jobs?: JobSender,
): Promise<string | null> {
  const actor = actorTypeOf(ctx);
  if (actor !== "user" && actor !== "system") throw new EnqueueRefusedError("actor_not_allowed");
  const staff = actor === "user" ? (ctx as Extract<RequestContext, { role: string }>) : null;
  if (staff) {
    const allowed: readonly MessageType[] = MESSAGE_TYPES_BY_ROLE[staff.role];
    if (!allowed.includes(input.type)) throw new EnqueueRefusedError("type_not_allowed");
    if (input.recipient.kind === "guardian" && staff.role === "teacher") {
      throw new EnqueueRefusedError("guardian_recipient_not_allowed");
    }
    const occasion = input.occasion ?? "";
    const occasionAllowed = occasion === "" || (input.type === "trial_confirmation" && /^[0-9a-f]{32}$/.test(occasion));
    if (!occasionAllowed || Object.keys(input.params ?? {}).length > 0) {
      throw new EnqueueRefusedError("system_only_fields");
    }
  }
  const sender = jobs ?? appJobSender();

  const id = randomUUID();
  const values = {
    id,
    tenantId: ctx.tenantId,
    branchId: input.branchId,
    messageType: input.type,
    recipientKind: input.recipient.kind,
    studentId: input.studentId,
    guardianId: input.recipient.kind === "guardian" ? input.recipient.guardianId : null,
    relatedType: MESSAGE_RELATED_TYPE_OF[input.type],
    relatedId: input.relatedId,
    occasion: input.occasion ?? "",
    params: input.params ?? {},
    requestedBy: staff ? staff.userId : null,
    ...(input.sendAfter ? { sendAfter: input.sendAfter } : {}),
  };

  let created: string | null = null;
  if (staff) {
    // No RETURNING: staff cannot read messages (ADR 0011 §3). The driver's row count tells a
    // new row from a duplicate; on a duplicate nothing was inserted, so no job is sent.
    const res = (await tx.insert(message).values(values).onConflictDoNothing()) as unknown as { count?: number };
    if (res.count === 0) return null;
  } else {
    const r = await tx.insert(message).values(values).onConflictDoNothing().returning({ id: message.id });
    created = r[0]?.id ?? null;
    if (!created) return null;
  }
  await sender.sendDeliver(tx, deliverPayload(ctx.tenantId, id), input.sendAfter);
  return created;
}
