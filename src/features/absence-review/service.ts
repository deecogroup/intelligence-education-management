import "server-only";
// The staff review queue of parents' absence messages (issue #134, ADR 0030 §8, migration 0191). Every function
// authorises `absence_reviews` first (403, audited), then reads and writes as the caller under row security. The
// sender's Zalo id is never selected. Nothing here logs.
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { absenceConversation, attendance, consentRecord, guardian, inboundMessage, student, studentGuardian, type AbsenceReviewReason, type Tx, withTenant } from "@/db";
import { lockParent } from "@/features/absence-messages/lock";
import { reasonText } from "@/features/absence-messages/texts";
import { rangeError, composeReason } from "@/features/portal-absence/schema";
import { fieldErrors } from "@/features/students/schemas";
import { auditPageView, writeAudit, writeAuditMany } from "@/lib/audit";
import { fail, ok, type ErrorCode } from "@/lib/errors";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import { appJobSender } from "@/lib/messaging/queue/jobs";
import { messageTypeEnabled } from "@/lib/messaging/type-enabled";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { messageContent, missingFields, readExtracted } from "./content";
import { dismissReviewSchema, recordFromReviewSchema } from "./schema";
import {
  ABSENCE_REVIEW_MAX_DAYS_BACK,
  ABSENCE_REVIEW_MAX_MESSAGES,
  ABSENCE_REVIEW_PAGE_SIZE,
  type DismissReviewItem,
  type GetReviewItem,
  type ListReviewItems,
  type RecordFromReview,
  type ReviewListRow,
  type ReviewMessage,
  type ReviewRecordRow,
} from "./types";

const invalid = (fields: Record<string, string>) => fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });

async function run<T>(ctx: PermissionContext, tx: Tx | undefined, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return tx ? fn(tx) : withTenant({ ...ctx, branchIds: [...ctx.branchIds] }, fn);
}

type ListRow = {
  kind: "conversation" | "messages";
  id: string;
  guardian_name: string;
  student_name: string | null;
  review_reason: AbsenceReviewReason | null;
  at: string;
  message_id: string | null;
  received_at: string | Date | null;
  body: string | null;
  payload: unknown;
  message_count: number;
};

export const listReviewItems: ListReviewItems = async (ctx, cursor, deps = {}) => {
  authorize(ctx, "read", "absence_reviews");
  return run(ctx, deps.tx, async (tx) => {
    // Both kinds in one statement, oldest first. A parent's messages are no item of their own while a conversation
    // of that parent waiting for staff is visible to this user (row security decides what "visible" is).
    const after = cursor ? sql`where (i.at, i.id) > (${cursor.at}::timestamptz, ${cursor.id}::uuid)` : sql``;
    const found = (await tx.execute(sql`
      with i as (
        select 'conversation'::text as kind, c.id, c.guardian_id, c.student_id, c.review_reason,
               coalesce((select min(m.received_at) from inbound_message m where m.absence_conversation_id = c.id), c.created_at) as at
          from absence_conversation c
         where c.state = 'needs_review'
        union all
        select 'messages', m.matched_guardian_id, m.matched_guardian_id, null, null, min(m.received_at)
          from inbound_message m
         where m.status = 'needs_review' and m.absence_conversation_id is null and m.matched_guardian_id is not null
           and not exists (select 1 from absence_conversation c
                            where c.guardian_id = m.matched_guardian_id and c.state = 'needs_review')
         group by m.matched_guardian_id
      )
      select i.kind, i.id, g.full_name as guardian_name, s.full_name as student_name, i.review_reason,
             to_char(i.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,
             l.id as message_id, l.received_at, l.body, l.payload,
             (select count(*)::int from inbound_message m
               where (i.kind = 'conversation' and m.absence_conversation_id = i.id)
                  or (m.matched_guardian_id = i.guardian_id and m.absence_conversation_id is null and m.status = 'needs_review')) as message_count
        from i
        join guardian g on g.id = i.guardian_id
        left join student s on s.id = i.student_id
        left join lateral (
          select m.id, m.received_at, m.body, m.payload from inbound_message m
           where (i.kind = 'conversation' and m.absence_conversation_id = i.id)
              or (m.matched_guardian_id = i.guardian_id and m.absence_conversation_id is null and m.status = 'needs_review')
           order by m.received_at desc, m.id desc limit 1
        ) l on true
        ${after}
       order by i.at, i.id
       limit ${ABSENCE_REVIEW_PAGE_SIZE + 1}`)) as unknown as ListRow[];
    const page = found.slice(0, ABSENCE_REVIEW_PAGE_SIZE);
    const rows: ReviewListRow[] = page.map((r) => {
      const waitingSince = new Date(r.at);
      return {
        ref: r.kind === "conversation" ? { kind: "conversation", id: r.id } : { kind: "messages", guardianId: r.id },
        guardianName: r.guardian_name,
        studentName: r.student_name,
        reviewReason: r.review_reason,
        waitingSince,
        latest: {
          id: r.message_id ?? r.id,
          receivedAt: r.received_at ? new Date(r.received_at) : waitingSince,
          content: messageContent(r.body, r.payload),
        },
        messageCount: r.message_count,
      };
    });
    const last = page.at(-1);
    await auditPageView(tx, deps.request, { action: "absence_review.list_viewed", entityType: "absence_conversation", metadata: { rows: rows.length } });
    return { rows, nextCursor: found.length > page.length && last ? { at: last.at, id: last.id } : null };
  });
};

const messageColumns = { id: inboundMessage.id, receivedAt: inboundMessage.receivedAt, body: inboundMessage.body, payload: inboundMessage.payload };
const toMessage = (m: { id: string; receivedAt: Date; body: string | null; payload: unknown }): ReviewMessage => ({
  id: m.id,
  receivedAt: m.receivedAt,
  content: messageContent(m.body, m.payload),
});

const waitingReplies = (tx: Tx, guardianId: string) =>
  tx
    .select(messageColumns)
    .from(inboundMessage)
    .where(and(eq(inboundMessage.matchedGuardianId, guardianId), isNull(inboundMessage.absenceConversationId), eq(inboundMessage.status, "needs_review")))
    .orderBy(asc(inboundMessage.receivedAt), asc(inboundMessage.id))
    .limit(ABSENCE_REVIEW_MAX_MESSAGES + 1);

export const getReviewItem: GetReviewItem = async (ctx, ref, deps = {}) => {
  authorize(ctx, "read", "absence_reviews");
  return run(ctx, deps.tx, async (tx) => {
    let conversation: typeof absenceConversation.$inferSelect | null = null;
    let guardianId: string;
    if (ref.kind === "conversation") {
      const [c] = await tx
        .select()
        .from(absenceConversation)
        .where(and(eq(absenceConversation.id, ref.id), eq(absenceConversation.state, "needs_review")));
      if (!c) return null;
      conversation = c;
      guardianId = c.guardianId;
    } else {
      guardianId = ref.guardianId;
      // Beside a visible conversation these messages are no item of their own.
      const [open] = await tx
        .select({ id: absenceConversation.id })
        .from(absenceConversation)
        .where(and(eq(absenceConversation.guardianId, guardianId), eq(absenceConversation.state, "needs_review")))
        .limit(1);
      if (open) return null;
    }
    const own = conversation
      ? await tx
          .select(messageColumns)
          .from(inboundMessage)
          .where(eq(inboundMessage.absenceConversationId, conversation.id))
          .orderBy(asc(inboundMessage.receivedAt), asc(inboundMessage.id))
          .limit(ABSENCE_REVIEW_MAX_MESSAGES + 1)
      : [];
    const waiting = await waitingReplies(tx, guardianId);
    if (!conversation && waiting.length === 0) return null;
    const [parent] = await tx.select({ id: guardian.id, fullName: guardian.fullName, phone: guardian.phone }).from(guardian).where(eq(guardian.id, guardianId));
    if (!parent) return null;
    const messages = own.slice(0, ABSENCE_REVIEW_MAX_MESSAGES);
    const replies = waiting.slice(0, ABSENCE_REVIEW_MAX_MESSAGES - messages.length);

    const linked = await tx
      .select({ studentId: student.id, fullName: student.fullName })
      .from(studentGuardian)
      .innerJoin(student, eq(student.id, studentGuardian.studentId))
      .where(eq(studentGuardian.guardianId, guardianId))
      .orderBy(asc(student.fullName), asc(student.id));
    const consents = linked.length
      ? await tx
          .select({ studentId: consentRecord.studentId, decision: consentRecord.decision })
          .from(consentRecord)
          .where(and(inArray(consentRecord.studentId, linked.map((c) => c.studentId)), eq(consentRecord.scope, "messages")))
          .orderBy(sql`${consentRecord.occurredAt} desc`, sql`${consentRecord.id} desc`)
      : [];
    // The newest decision of each child decides (as app_absence_candidates does).
    const newest = new Map<string, string>();
    for (const c of consents) if (!newest.has(c.studentId)) newest.set(c.studentId, c.decision);

    const extracted = readExtracted(conversation?.extracted ?? {}, conversation?.studentId ?? null);
    await auditPageView(tx, deps.request, {
      action: "absence_review.viewed",
      entityType: conversation ? "absence_conversation" : "guardian",
      entityId: conversation?.id ?? guardianId,
      metadata: { shownCount: messages.length + replies.length },
    });
    return {
      ref,
      version: conversation?.version ?? null,
      guardian: parent,
      reviewReason: conversation?.reviewReason ?? null,
      followUpsAsked: conversation?.followUpsAsked ?? 0,
      messages: messages.map(toMessage),
      replies: replies.map(toMessage),
      extracted,
      missing: missingFields(extracted),
      hasMore: own.length + waiting.length > messages.length + replies.length,
      children: linked.map((c) => ({ studentId: c.studentId, fullName: c.fullName, messagesConsent: newest.get(c.studentId) === "granted" })),
    };
  });
};

export type ReviewSession = {
  studentId: string;
  sessionId: string;
  classId: string;
  className: string;
  /** Local day in the center's time zone. */
  day: string;
  startsAt: Date;
  /** The teacher saved a mark: recording does not change it. */
  marked: boolean;
};

/**
 * The classes of the children from the earliest day staff may record, so the form can show which ones the chosen
 * dates cover. The same sessions as app_absence_sessions(), which the app role may not call: app_session_roster() gives
 * the roster of the day without paused students (sales cannot read the pauses). No end date, as recording has none.
 * Call with the children of an item the caller may see (GetReviewItem).
 */
export async function reviewSessions(tx: Tx, ctx: PermissionContext, studentIds: readonly string[]): Promise<{ today: string; earliest: string; timeZone: string; sessions: ReviewSession[] }> {
  authorize(ctx, "read", "absence_reviews");
  const { today, timeZone } = await tenantToday({ tx }, ctx.tenantId);
  const shift = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const earliest = shift(-ABSENCE_REVIEW_MAX_DAYS_BACK);
  const sessions: ReviewSession[] = [];
  for (const studentId of studentIds) {
    const found = (await tx.execute(sql`
      select cs.id, cs.class_id, c.name as class_name, cs.starts_at, (cs.starts_at at time zone ${timeZone})::date::text as day
        from class_session cs
        join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
       where cs.status <> 'cancelled'
         and (cs.starts_at at time zone ${timeZone})::date >= ${earliest}::date
         and cs.class_id in (select ce.class_id from class_enrolment ce where ce.student_id = ${studentId})
         and exists (select 1 from app_session_roster(cs.id) r where r.student_id = ${studentId})
       order by cs.starts_at, cs.id`)) as unknown as { id: string; class_id: string; class_name: string; starts_at: string | Date; day: string }[];
    const marked = found.length
      ? await tx
          .select({ sessionId: attendance.classSessionId })
          .from(attendance)
          .where(and(eq(attendance.studentId, studentId), inArray(attendance.classSessionId, found.map((f) => f.id))))
      : [];
    const has = new Set(marked.map((m) => m.sessionId));
    for (const f of found) {
      sessions.push({ studentId, sessionId: f.id, classId: f.class_id, className: f.class_name, day: f.day, startsAt: new Date(f.starts_at), marked: has.has(f.id) });
    }
  }
  return { today, earliest, timeZone, sessions };
}

export const recordFromReview: RecordFromReview = async (deps, ctx, raw) => {
  authorize(ctx, "write", "absence_reviews");
  const parsed = recordFromReviewSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const range = rangeError(input);
  if (range) return invalid(range);
  const { tx } = deps;
  const conversationId = input.ref.kind === "conversation" ? input.ref.id : null;
  const guardianId = input.ref.kind === "messages" ? input.ref.guardianId : null;
  const reason = composeReason(input.reason, input.note, reasonText);
  const [row] = (await tx.execute(sql`
    select * from app_absence_review_record(${conversationId}, ${input.version}, ${guardianId},
      ${sql.param(`{${input.messageIds.join(",")}}`)}::uuid[], ${input.studentId}, ${input.fromDate}::date, ${input.toDate}::date, ${reason})`)) as unknown as ReviewRecordRow[];

  switch (row.outcome) {
    case "stale":
      return fail("conflict.stale");
    case "not_found":
      return fail("not_found");
    case "invalid_range":
      return invalid({ toDate: "absences.invalid_range" });
    case "too_old":
      return invalid({ fromDate: "absences.too_old" });
    case "no_sessions":
      return invalid({ fromDate: "absences.no_sessions" });
  }
  // Both recorded outcomes: one confirmation to the parent who wrote (a second call files nothing). Staff cannot read
  // messages back, so a delivery job is how a new row is told from one filed before.
  const sender = deps.jobs ?? appJobSender();
  let filed = false;
  await enqueueMessage(
    tx,
    { ...ctx, branchIds: [...ctx.branchIds] },
    {
      type: "absence_confirmation",
      branchId: row.branch_id!,
      studentId: input.studentId,
      recipient: { kind: "guardian", guardianId: row.guardian_id! },
      relatedId: row.absence_report_id!,
    },
    {
      sendDeliver: async (...job) => {
        filed = true;
        await sender.sendDeliver(...job);
      },
    },
  );
  const enabled = await messageTypeEnabled(tx, ctx, "absence_confirmation");
  if (row.outcome === "recorded") {
    await writeAudit(tx, {
      action: "absence.recorded",
      entityType: "absence_report",
      entityId: row.absence_report_id!,
      branchId: row.branch_id,
      metadata: {
        studentId: input.studentId,
        fromDate: input.fromDate,
        toDate: input.toDate,
        mergedCount: 0,
        mergedIds: [],
        lessonCount: row.class_session_ids.length,
        source: "zalo",
        conversationId: row.conversation_id!,
      },
      request: deps.request,
    });
  }
  return ok({
    absenceReportId: row.absence_report_id!,
    alreadyRecorded: row.outcome === "already_recorded",
    lessonCount: row.class_session_ids.length,
    markedCount: row.marked_session_ids.length,
    confirmation: !filed ? "already_filed" : enabled ? "filed" : "off",
  });
};

/** Rolls the dismissal back: something on screen was handled or changed meanwhile. */
class Stale extends Error {}

export const dismissReviewItem: DismissReviewItem = async (deps, ctx, raw) => {
  authorize(ctx, "write", "absence_reviews");
  const parsed = dismissReviewSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  let guardianId: string;
  if (input.ref.kind === "conversation") {
    const [c] = await tx.select({ guardianId: absenceConversation.guardianId }).from(absenceConversation).where(eq(absenceConversation.id, input.ref.id));
    if (!c) return fail("not_found");
    guardianId = c.guardianId;
  } else {
    guardianId = input.ref.guardianId;
  }
  await lockParent(tx, ctx.tenantId, guardianId);
  const note = input.note === "" ? null : input.note;
  const dismissed = { status: "dismissed" as const, reviewNote: note, version: sql`${inboundMessage.version} + 1` };
  const conversationId = input.ref.kind === "conversation" ? input.ref.id : null;
  const ids = [...new Set(input.messageIds)];

  try {
    await tx.transaction(async (sp) => {
      if (conversationId) {
        const closed = await sp
          .update(absenceConversation)
          .set({ state: "cancelled", reviewNote: note, version: sql`${absenceConversation.version} + 1` })
          .where(
            and(eq(absenceConversation.id, conversationId), eq(absenceConversation.version, input.version!), eq(absenceConversation.state, "needs_review")),
          )
          .returning({ id: absenceConversation.id });
        if (closed.length !== 1) throw new Stale();
        await sp
          .update(inboundMessage)
          .set(dismissed)
          .where(and(eq(inboundMessage.absenceConversationId, conversationId), eq(inboundMessage.status, "needs_review")));
      }
      const done = ids.length
        ? await sp
            .update(inboundMessage)
            .set(dismissed)
            .where(
              and(
                inArray(inboundMessage.id, ids),
                eq(inboundMessage.matchedGuardianId, guardianId),
                eq(inboundMessage.status, "needs_review"),
                isNull(inboundMessage.absenceConversationId),
              ),
            )
            .returning({ id: inboundMessage.id })
        : [];
      if (done.length !== ids.length) throw new Stale();
      if (conversationId) {
        await writeAudit(sp, {
          action: "absence_review.dismissed",
          entityType: "absence_conversation",
          entityId: conversationId,
          metadata: { laterCount: done.length },
          request: deps.request,
        });
      } else {
        await writeAuditMany(
          sp,
          done.map((m) => ({
            action: "inbound_message.reviewed" as const,
            entityType: "inbound_message" as const,
            entityId: m.id,
            metadata: { status: "dismissed" as const },
            request: deps.request,
          })),
        );
      }
    });
  } catch (e) {
    if (e instanceof Stale) return fail("conflict.stale");
    throw e;
  }
  return ok({ done: true as const });
};
