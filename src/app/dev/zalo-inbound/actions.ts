"use server";

// The Zalo simulator's actions (ADR 0028 §7): a signed-in owner of this center, never in production. 0007 order:
// handleStaffAction, requireStaff, then the deployment, authorize and zod. A parent is read through the owner's own
// access before anything is written for it as `system`.
import { and, eq, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { guardian, guardianChannelLink, studentGuardian, withSystemActor, withTenant } from "@/db";
import { auditRequestFromHeaders, writeAudit } from "@/lib/audit";
import { requireStaff, type StaffSession } from "@/lib/auth";
import { fail, ok, type Result } from "@/lib/errors";
import { buildAbsenceQuickReply, parseQuickReply } from "@/lib/messaging/inbound/quick-reply";
import { BROKEN_QUICK_REPLY, SIM_PREFIX, simSenderOf, simulatedEvent, simulatorOpen, UNKNOWN_SENDER } from "@/lib/messaging/inbound/simulator";
import { storeInboundMessage, type StoredMessage } from "@/lib/messaging/inbound/store";
import { parseZaloEvent } from "@/lib/messaging/inbound/zalo-event";
import { authorize, handleStaffAction } from "@/lib/permissions";
import { REASON_CHOICES } from "@/features/portal-absence/schema";
import { ZALO_SIMULATOR_PATH } from "@/lib/tenancy/routes";

export type LinkState = Result<{ linked: boolean }> | null;
export type SendState = Result<StoredMessage & { event: string }> | null;

/** The parent, if the owner's own access shows one that is not merged away. */
async function ownParent(session: StaffSession, guardianId: string): Promise<boolean> {
  const rows = await withTenant(session.ctx, (tx) =>
    tx
      .select({ id: guardian.id })
      .from(guardian)
      .where(and(eq(guardian.id, guardianId), isNull(guardian.mergedIntoId))),
  );
  return rows.length > 0;
}

const linkSchema = z.object({ guardianId: z.uuid(), intent: z.enum(["link", "unlink"]) });

export async function changeSimulatorLinkAction(_prev: LinkState, form: FormData): Promise<LinkState> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!simulatorOpen()) return fail("not_found");
    authorize(session, "write", "settings");
    const input = linkSchema.safeParse(Object.fromEntries(form));
    if (!input.success) return fail("validation.invalid");
    const { guardianId, intent } = input.data;
    if (!(await ownParent(session, guardianId))) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    const senderId = simSenderOf(guardianId);
    await withSystemActor(session.ctx.tenantId, async (tx) => {
      if (intent === "unlink") {
        await tx.delete(guardianChannelLink).where(and(eq(guardianChannelLink.channel, "zalo"), eq(guardianChannelLink.externalUserId, senderId)));
        return;
      }
      const added = await tx
        .insert(guardianChannelLink)
        .values({ tenantId: session.ctx.tenantId, channel: "zalo", externalUserId: senderId, guardianId, source: "simulator" })
        .onConflictDoNothing()
        .returning({ guardianId: guardianChannelLink.guardianId });
      if (added.length === 0) return;
      await writeAudit(tx, {
        action: "guardian.channel_linked",
        entityType: "guardian",
        entityId: guardianId,
        metadata: { channel: "zalo", via: "simulator" },
        actor: { type: "user", userId: session.ctx.userId },
        request,
      });
    });
    revalidatePath(ZALO_SIMULATOR_PATH);
    return ok({ linked: intent === "link" });
  });
}

const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" ? undefined : v), schema.optional());

const sendSchema = z.object({
  guardianId: z.uuid(),
  sender: z.enum(["linked", "unknown"]),
  kind: z.enum(["text", "absence", "broken", "picture", "repeat"]),
  text: optional(z.string().max(6000)),
  studentId: optional(z.uuid()),
  fromDate: optional(z.string().max(32)),
  toDate: optional(z.string().max(32)),
  reason: optional(z.enum(REASON_CHOICES)),
  event: optional(z.string().max(40_000)),
});

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** The event to deliver, or null when the form does not make one. */
async function eventOf(session: StaffSession, input: z.infer<typeof sendSchema>): Promise<unknown> {
  // "Send the same one again": the event of the last send, unchanged.
  if (input.kind === "repeat") return input.event ? parseJson(input.event) : null;
  const senderId = input.sender === "linked" ? simSenderOf(input.guardianId) : UNKNOWN_SENDER;
  if (input.kind === "picture") return simulatedEvent(senderId, { kind: "picture" });
  if (input.kind === "broken") return simulatedEvent(senderId, { kind: "text", text: BROKEN_QUICK_REPLY });
  if (input.kind === "text") return input.text?.trim() ? simulatedEvent(senderId, { kind: "text", text: input.text }) : null;

  if (input.studentId) {
    const studentId = input.studentId;
    const child = await withTenant(session.ctx, (tx) =>
      tx
        .select({ id: studentGuardian.studentId })
        .from(studentGuardian)
        .where(and(eq(studentGuardian.guardianId, input.guardianId), eq(studentGuardian.studentId, studentId))),
    );
    if (child.length === 0) return null;
  }
  const text = buildAbsenceQuickReply(input);
  // A button only ever sends a readable quick reply; dates that are not one are a form error here.
  return parseQuickReply(text).kind === "absence" ? simulatedEvent(senderId, { kind: "text", text }) : null;
}

export async function sendSimulatedMessageAction(_prev: SendState, form: FormData): Promise<SendState> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!simulatorOpen()) return fail("not_found");
    authorize(session, "write", "settings");
    const input = sendSchema.safeParse(Object.fromEntries(form));
    if (!input.success) return fail("validation.invalid");
    if (!(await ownParent(session, input.data.guardianId))) return fail("not_found");
    const event = await eventOf(session, input.data);
    const parsed = parseZaloEvent(event);
    if (parsed.kind !== "message") return fail("validation.invalid");
    const { externalId, senderId } = parsed.message;
    // Only test senders: the simulator never writes a message of a real Zalo user.
    if (externalId === null || !senderId.startsWith(SIM_PREFIX)) return fail("validation.invalid");
    const stored = await storeInboundMessage(session.ctx.tenantId, { ...parsed.message, externalId });
    revalidatePath(ZALO_SIMULATOR_PATH);
    return ok({ ...stored, event: JSON.stringify(event) });
  });
}
