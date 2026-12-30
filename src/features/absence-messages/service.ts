// Reads what a parent wrote on Zalo and takes the next step (issue #136, ADR 0030 §2-§5): record the absence, ask
// for what is missing, or hand it to staff. Runs in the worker as the `system` actor of one center. No
// "server-only". Nothing here logs: the text, names, draft and AI answer never leave this module.
//
// Job `inbound.process`, three phases: (1) a transaction that takes the parent's messages and decides whether their
// text may be sent to the AI; (2) the AI call, outside any transaction; (3) a transaction that checks that nothing
// changed and writes. The parent's advisory lock is taken first in every transaction.
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  absenceConversation,
  inboundMessage,
  INBOUND_MESSAGE_MAX_ATTEMPTS,
  TenantNotActiveError,
  withSystemActor,
  type AbsenceReviewReason,
  type InboundMessageStatus,
  type SystemContext,
  type Tx,
} from "@/db";
import { composeReason, REASON_CHOICES } from "@/features/portal-absence/schema";
import {
  ABSENCE_AI_MAX_TEXT,
  ABSENCE_AI_MIN_CONFIDENCE,
  ABSENCE_FIELDS,
  type AbsenceAiInput,
  type AbsenceAiOutput,
  type AbsenceAiResult,
} from "@/lib/ai/absence/types";
import { readAbsenceText } from "@/lib/ai/absence/read";
import { redactForAi } from "@/lib/ai/absence/redact";
import { writeAudit } from "@/lib/audit/write";
import { todayIn } from "@/lib/format/date";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import { deliverPayload } from "@/lib/messaging/queue/queues";
import { getTenantSettings } from "@/lib/settings/read";
import { tenantToday } from "@/lib/tenancy/today";
import { readCandidates } from "./candidates";
import { decideNextStep, type DecisionFacts } from "./decide";
import { missingFieldsText, reasonText } from "./texts";
import {
  ABSENCE_AI_MAX_PER_DAY,
  ABSENCE_REPLY_HOURS,
  type AbsenceCandidate,
  type AbsenceDraft,
  type AbsenceRecordRow,
  type NextStep,
  type ProcessDeps,
  type ProcessInboundMessages,
  type ProcessOutcome,
  type SweepAbsenceConversations,
} from "./types";

const DAY_MS = 86_400_000;
/** A `received` message this old lost its job: the sweep sends another. */
const LOST_JOB_MS = 60_000;

type Draft = AbsenceDraft & { studentId?: string };
type Job = { tenantId: string; guardianId: string };

/** Another writer got there first: nothing of this run is kept and the job is sent again. */
class Conflict extends Error {}

type Batch = {
  id: string;
  body: string | null;
  payload: unknown;
  receivedAt: Date;
};

type Conversation = typeof absenceConversation.$inferSelect;

/** What phase 1 found. `input` set: ask the AI. */
type Plan = {
  batch: Batch[];
  conversation: { id: string; version: number } | null;
  input: (AbsenceAiInput & { refs: ReadonlyMap<string, string> }) | null;
};

const quickReply = z.object({
  kind: z.literal("absence"),
  studentId: z.uuid().optional(),
  fromDate: z.iso.date().optional(),
  toDate: z.iso.date().optional(),
  reason: z.enum(REASON_CHOICES).optional(),
});

/** `absence_conversation.extracted`, read with suspicion: only well-formed fields count. */
const storedDraft = z.object({
  fromDate: z.iso.date().optional().catch(undefined),
  toDate: z.iso.date().optional().catch(undefined),
  reason: z.enum(REASON_CHOICES).optional().catch(undefined),
  asked: z.array(z.enum(ABSENCE_FIELDS)).optional().catch(undefined),
});

const readStored = (value: unknown): AbsenceDraft => storedDraft.catch({}).parse(value);

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

/** One job at a time per parent, also against a second worker. Held until the transaction ends. */
async function lockParent(tx: Tx, job: Job): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`absence:${job.tenantId}:${job.guardianId}`}, 0))`);
}

async function lockReceived(tx: Tx, guardianId: string): Promise<(Batch & { processAttempts: number })[]> {
  return tx
    .select({
      id: inboundMessage.id,
      body: inboundMessage.body,
      payload: inboundMessage.payload,
      receivedAt: inboundMessage.receivedAt,
      processAttempts: inboundMessage.processAttempts,
    })
    .from(inboundMessage)
    .where(and(eq(inboundMessage.matchedGuardianId, guardianId), eq(inboundMessage.status, "received")))
    .orderBy(asc(inboundMessage.receivedAt), asc(inboundMessage.createdAt), asc(inboundMessage.id))
    .for("update");
}

/** The conversation this parent is in: an open one, else one staff got within the last day. */
async function currentConversation(tx: Tx, guardianId: string, now: Date): Promise<Conversation | undefined> {
  const [found] = await tx
    .select()
    .from(absenceConversation)
    .where(
      and(
        eq(absenceConversation.guardianId, guardianId),
        eq(absenceConversation.channel, "zalo"),
        inArray(absenceConversation.state, ["collecting", "awaiting_reply", "needs_review"]),
        gt(absenceConversation.lastMessageAt, new Date(now.getTime() - ABSENCE_REPLY_HOURS * 3_600_000)),
      ),
    )
    .orderBy(sql`${absenceConversation.state} = 'needs_review'`, desc(absenceConversation.lastMessageAt), desc(absenceConversation.createdAt))
    .limit(1);
  return found;
}

const givenNameOf = (fullName: string) => fullName.replace(/\(.*?\)/g, "").trim().split(/\s+/).at(-1) ?? "";

/** Exactly what the AI may receive (ADR 0030 §3), and the way back from `c1` to the child. */
export function buildAiInput(
  text: string,
  candidates: readonly AbsenceCandidate[],
  today: string,
  timeZone: string,
  asked: AbsenceDraft["asked"],
): NonNullable<Plan["input"]> {
  const names = candidates.map((c) => givenNameOf(c.fullName));
  const refs = new Map<string, string>();
  const children = candidates.map((c, i) => {
    const ref = `c${i + 1}`;
    refs.set(ref, c.studentId);
    return {
      ref,
      // Two children with one given name cannot be told apart, so neither is sent: we ask.
      givenName: names.filter((n) => n === names[i]).length > 1 ? "" : names[i],
      sessionDates: [...new Set(c.sessionStarts.map((s) => todayIn(timeZone, s)))],
    };
  });
  return { text, children, today, asked: asked ?? [], refs };
}

const isText = (m: Batch) => m.body !== null && m.payload === null;

/** Links the messages to the conversation (if any) and gives them their final status. */
async function settle(tx: Tx, ids: readonly string[], status: InboundMessageStatus, conversationId: string | null): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(inboundMessage)
    .set({ status, ...(conversationId && { absenceConversationId: conversationId }), version: sql`${inboundMessage.version} + 1` })
    .where(inArray(inboundMessage.id, [...ids]));
}

type Writable = {
  studentId?: string | null;
  extracted?: AbsenceDraft;
  state: Conversation["state"];
  followUpsAsked?: number;
  reviewReason?: AbsenceReviewReason | null;
  reviewDueAt: Date | null;
};

async function saveConversation(tx: Tx, job: Job, existing: Conversation | undefined, values: Writable, now: Date): Promise<string> {
  if (existing) {
    const updated = await tx
      .update(absenceConversation)
      .set({ ...values, lastMessageAt: now, version: existing.version + 1 })
      .where(and(eq(absenceConversation.id, existing.id), eq(absenceConversation.version, existing.version)))
      .returning({ id: absenceConversation.id });
    if (updated.length === 0) throw new Conflict();
    return existing.id;
  }
  const [created] = await tx
    .insert(absenceConversation)
    .values({ tenantId: job.tenantId, guardianId: job.guardianId, channel: "zalo", lastMessageAt: now, ...values })
    .returning({ id: absenceConversation.id });
  return created.id;
}

/** The messages go to staff with a conversation that says why; one staff already have only gets the messages. */
async function handOver(
  tx: Tx,
  job: Job,
  ids: readonly string[],
  existing: Conversation | undefined,
  reason: AbsenceReviewReason,
  now: Date,
  draft?: Draft,
): Promise<ProcessOutcome> {
  let id: string;
  if (existing?.state === "needs_review") {
    await tx.update(absenceConversation).set({ lastMessageAt: now, version: existing.version + 1 }).where(eq(absenceConversation.id, existing.id));
    id = existing.id;
  } else {
    id = await saveConversation(
      tx,
      job,
      existing,
      {
        state: "needs_review",
        reviewReason: reason,
        reviewDueAt: null,
        ...(draft && { studentId: draft.studentId ?? null, extracted: fieldsOf(draft) }),
      },
      now,
    );
  }
  await settle(tx, ids, "needs_review", id);
  return "review";
}

/** The fields of a draft as stored: the child is the `student_id` column. */
function fieldsOf({ fromDate, toDate, reason }: Draft): AbsenceDraft {
  return { ...(fromDate && { fromDate }), ...(toDate && { toDate }), ...(reason && { reason }) };
}

/** Unanswered questions that were not sent yet are replaced by the newer one. */
async function cancelUnsentQuestions(tx: Tx, conversationId: string): Promise<void> {
  await tx.execute(
    sql`update message set status = 'cancelled'
         where message_type = 'absence_follow_up' and related_type = 'absence_conversation' and related_id = ${conversationId}
           and status in ('queued', 'held_quiet_hours')`,
  );
}

async function ask(
  tx: Tx,
  ctx: SystemContext,
  job: Job,
  deps: ProcessDeps,
  existing: Conversation | undefined,
  draft: Draft,
  step: Extract<NextStep, { kind: "ask" }>,
  candidates: readonly AbsenceCandidate[],
  ids: readonly string[],
  now: Date,
): Promise<ProcessOutcome> {
  // The center switched the question off (#678): it would be skipped at sending and the parent never asked.
  const [rule] = await rows<{ enabled: boolean }>(tx, sql`select enabled from app_message_rules('absence_follow_up', ${now.toISOString()}::timestamptz)`);
  if (!rule.enabled) return handOver(tx, job, ids, existing, "questions_off", now, draft);
  const asked = (existing?.followUpsAsked ?? 0) + 1;
  const about = candidates.find((c) => c.studentId === draft.studentId) ?? candidates.find((c) => c.messagesConsent)!;
  const conversationId = await saveConversation(
    tx,
    job,
    existing,
    {
      state: "awaiting_reply",
      studentId: draft.studentId ?? null,
      extracted: { ...fieldsOf(draft), asked: step.fields },
      followUpsAsked: asked,
      reviewDueAt: step.reviewDueAt,
    },
    now,
  );
  await cancelUnsentQuestions(tx, conversationId);
  await enqueueMessage(
    tx,
    ctx,
    {
      type: "absence_follow_up",
      branchId: about.branchId,
      studentId: about.studentId,
      recipient: { kind: "guardian", guardianId: job.guardianId },
      relatedId: conversationId,
      occasion: `q${asked}`,
      params: { thong_tin_thieu: missingFieldsText(step.fields) },
    },
    deps.jobs,
  );
  await settle(tx, ids, "processed", conversationId);
  return "asked";
}

/** Takes the step `decideNextStep` chose. A refusal of the record function leads to another step. */
async function act(
  tx: Tx,
  ctx: SystemContext,
  job: Job,
  deps: ProcessDeps,
  existing: Conversation | undefined,
  draft: Draft,
  facts: DecisionFacts,
  ids: readonly string[],
): Promise<ProcessOutcome> {
  const { now, candidates } = facts;
  const step = decideNextStep(draft, facts);
  if (step.kind === "review") return handOver(tx, job, ids, existing, step.reason, now, draft);
  if (step.kind === "ask") return ask(tx, ctx, job, deps, existing, draft, step, candidates, ids, now);

  const conversationId = await saveConversation(
    tx,
    job,
    existing,
    { state: "collecting", studentId: step.studentId, extracted: fieldsOf(draft), reviewDueAt: null },
    now,
  );
  const [row] = await rows<AbsenceRecordRow>(
    tx,
    sql`select outcome, absence_report_id, branch_id, class_session_ids, message_id
          from app_absence_conversation_record(${conversationId}, ${step.studentId}, ${step.fromDate}::date, ${step.toDate}::date,
                                               ${composeReason(step.reason, "", reasonText)})`,
  );
  // The row as this transaction left it (the function moves the version on).
  const [saved] = await tx.select().from(absenceConversation).where(eq(absenceConversation.id, conversationId));
  switch (row.outcome) {
    case "recorded":
    case "already_recorded": {
      await settle(tx, ids, "processed", conversationId);
      if (row.message_id) await deps.jobs.sendDeliver(tx, deliverPayload(job.tenantId, row.message_id));
      if (row.outcome === "recorded") {
        await writeAudit(tx, {
          action: "absence.recorded",
          entityType: "absence_report",
          entityId: row.absence_report_id!,
          branchId: row.branch_id,
          actor: { type: "system" },
          metadata: {
            studentId: step.studentId,
            fromDate: step.fromDate,
            toDate: step.toDate,
            mergedCount: 0,
            mergedIds: [],
            lessonCount: row.class_session_ids?.length ?? 0,
            source: "zalo",
          },
        });
      }
      return "recorded";
    }
    case "not_open":
      throw new Conflict();
    case "not_found":
      return handOver(tx, job, ids, saved, "no_child", now, { ...draft, studentId: undefined });
    case "no_sessions":
    case "invalid_range": {
      // No class on these days: they count as missing.
      const without: Draft = { ...draft, studentId: step.studentId, fromDate: undefined, toDate: undefined };
      const next = decideNextStep(without, facts);
      if (next.kind === "ask") return ask(tx, ctx, job, deps, saved, without, next, candidates, ids, now);
      const reason = next.kind === "review" && !(next.reason === "follow_ups_used" && row.outcome === "no_sessions") ? next.reason : "no_sessions";
      return handOver(tx, job, ids, saved, reason, now, without);
    }
    default:
      return handOver(tx, job, ids, saved, row.outcome, now, draft);
  }
}

type Phase1 = Plan | ProcessOutcome;

/** Phase 1: take the messages, count the try, and decide whether the text goes to the AI. */
async function prepare(tx: Tx, job: Job, deps: ProcessDeps, now: Date): Promise<Phase1> {
  await lockParent(tx, job);
  const locked = await lockReceived(tx, job.guardianId);
  // Too old to answer (the sweep does the same): the parent would get an answer out of nowhere.
  const stale = locked.filter((m) => m.receivedAt.getTime() < now.getTime() - DAY_MS);
  await settle(tx, stale.map((m) => m.id), "needs_review", null);
  const batch = locked.filter((m) => !stale.includes(m));
  if (batch.length === 0) return "nothing_to_do";
  const ids = batch.map((m) => m.id);
  const existing = await currentConversation(tx, job.guardianId, now);

  if (batch.some((m) => m.processAttempts >= INBOUND_MESSAGE_MAX_ATTEMPTS)) {
    return handOver(tx, job, ids, existing, "internal_error", now);
  }
  await tx
    .update(inboundMessage)
    .set({ processAttempts: sql`${inboundMessage.processAttempts} + 1`, version: sql`${inboundMessage.version} + 1` })
    .where(inArray(inboundMessage.id, ids));

  const plan: Plan = { batch, conversation: existing ? { id: existing.id, version: existing.version } : null, input: null };
  const texts = batch.filter(isText);
  if (texts.length === 0 || !deps.ai) return plan;

  const settings = await getTenantSettings(tx, ["absence.ai_enabled"]);
  if (!settings["absence.ai_enabled"]) return plan;
  const candidates = await readCandidates(tx, job.guardianId);
  // The text may be about any of the children, so every one must have consent (defaults row 482).
  if (candidates.length === 0 || !candidates.every((c) => c.dataUseConsent)) return plan;
  const text = redactForAi(texts.map((m) => m.body).join("\n"));
  if (text === "" || text.length > ABSENCE_AI_MAX_TEXT) return plan;
  const [{ calls }] = await tx
    .select({ calls: count() })
    .from(inboundMessage)
    .where(
      and(
        eq(inboundMessage.matchedGuardianId, job.guardianId),
        gt(inboundMessage.processAttempts, 0),
        isNotNull(inboundMessage.body),
        gt(inboundMessage.receivedAt, new Date(now.getTime() - DAY_MS)),
      ),
    );
  if (calls > ABSENCE_AI_MAX_PER_DAY) return plan;

  const { today, timeZone } = await tenantToday({ tx, now: () => now }, job.tenantId);
  const asked = existing?.state === "awaiting_reply" ? readStored(existing.extracted).asked : undefined;
  plan.input = buildAiInput(text, candidates, today, timeZone, asked);
  return plan;
}

const sure = <T extends { confidence: number }>(field: T | null): T | null =>
  field && field.confidence >= ABSENCE_AI_MIN_CONFIDENCE ? field : null;

/** The certain fields of the AI's answer. `unclearChild`: the text names a child we cannot tell. */
function aiFields(output: AbsenceAiOutput, refs: ReadonlyMap<string, string>): { patch: Draft; unclearChild: boolean } {
  const child = sure(output.childRef);
  const dates = sure(output.dates);
  const reason = sure(output.reason);
  return {
    patch: {
      ...(child && { studentId: refs.get(child.value) }),
      ...(dates && { fromDate: dates.from, toDate: dates.to }),
      ...(reason && { reason: reason.value }),
    },
    unclearChild: !!output.childRef && !child,
  };
}

/** Phase 3: check that nothing changed, then record, ask or hand over. */
async function conclude(
  tx: Tx,
  ctx: SystemContext,
  job: Job,
  deps: ProcessDeps,
  plan: Plan,
  result: AbsenceAiResult | null,
  now: Date,
): Promise<ProcessOutcome> {
  await lockParent(tx, job);
  const planned = new Set(plan.batch.map((m) => m.id));
  const still = (await lockReceived(tx, job.guardianId)).filter((m) => planned.has(m.id));
  const existing = await currentConversation(tx, job.guardianId, now);
  if (still.length !== planned.size || existing?.id !== plan.conversation?.id || existing?.version !== plan.conversation?.version) {
    throw new Conflict();
  }

  const texts = plan.batch.filter(isText);
  const buttons = plan.batch.flatMap((m) => {
    const parsed = quickReply.safeParse(m.payload);
    return parsed.success ? [{ message: m, fields: parsed.data }] : [];
  });
  const all = plan.batch.map((m) => m.id);
  const candidates = await readCandidates(tx, job.guardianId);
  // Messages that only go to staff join a conversation staff already have; never one still waiting for an answer.
  const theirs = existing?.state === "needs_review" ? existing.id : null;

  if (candidates.length === 0) return handOver(tx, job, all, existing, "no_child", now);
  if (result && !result.ok) return handOver(tx, job, all, existing, result.error, now);

  const output = result?.output;
  const absence = !!output && output.intent !== "other" && output.intentConfidence >= ABSENCE_AI_MIN_CONFIDENCE;
  if (output?.intent === "several") return handOver(tx, job, all, existing, "several_absences", now);
  // Text that was not read, or is not about an absence, waits for staff; a pressed button still counts.
  if (!absence && buttons.length === 0) {
    await settle(tx, all, "needs_review", theirs);
    return "to_staff";
  }
  const unused = absence ? [] : texts.map((m) => m.id);
  await settle(tx, unused, "needs_review", theirs);
  const used = all.filter((id) => !unused.includes(id));

  // What the conversation already knows; one staff have starts afresh (a complete message is recorded on its own).
  const open = existing && existing.state !== "needs_review" ? existing : undefined;
  let draft: Draft = open ? { ...fieldsOf(readStored(open.extracted)), ...(open.studentId && { studentId: open.studentId }) } : {};
  const ai = absence && plan.input ? aiFields(output, plan.input.refs) : null;
  const patchFrom = (fields: z.infer<typeof quickReply>): Draft => ({
    // Anyone can type a button's text: a child that is not this parent's is ignored.
    ...(fields.studentId && candidates.some((c) => c.studentId === fields.studentId) && { studentId: fields.studentId }),
    ...(fields.fromDate && { fromDate: fields.fromDate, toDate: fields.toDate ?? fields.fromDate }),
    ...(fields.reason && { reason: fields.reason }),
  });
  // Oldest first: a newer certain answer replaces an older one.
  const lastText = Math.max(0, ...texts.map((m) => m.receivedAt.getTime()));
  for (const b of buttons.filter((b) => b.message.receivedAt.getTime() < lastText)) draft = { ...draft, ...patchFrom(b.fields) };
  if (ai) draft = { ...draft, ...ai.patch };
  for (const b of buttons.filter((b) => b.message.receivedAt.getTime() >= lastText)) draft = { ...draft, ...patchFrom(b.fields) };
  // One child only: that child is meant, unless the text names another.
  if (!draft.studentId && candidates.length === 1 && !ai?.unclearChild) draft.studentId = candidates[0].studentId;

  const settings = await getTenantSettings(tx, ["absence.max_follow_ups", "absence.portal_max_days_ahead"]);
  const { today } = await tenantToday({ tx, now: () => now }, job.tenantId);
  const facts: DecisionFacts = {
    candidates,
    followUpsAsked: open?.followUpsAsked ?? 0,
    maxFollowUps: settings["absence.max_follow_ups"],
    today,
    maxDaysAhead: settings["absence.portal_max_days_ahead"],
    now,
  };

  if (existing?.state === "needs_review") {
    // Staff have it: nothing is asked. Complete by itself and allowed: a new conversation is recorded.
    const step = decideNextStep(draft, facts);
    if (step.kind !== "record") return handOver(tx, job, used, existing, "follow_ups_used", now);
    return act(tx, ctx, job, deps, undefined, draft, { ...facts, maxFollowUps: 0 }, used);
  }
  return act(tx, ctx, job, deps, open, draft, facts, used);
}

export const processInboundMessages: ProcessInboundMessages = async (job, deps) => {
  const now = (deps.now ?? (() => new Date()))();
  try {
    const plan = await withSystemActor(job.tenantId, (tx) => prepare(tx, job, deps, now), deps.db);
    if (typeof plan === "string") return plan;

    let result: AbsenceAiResult | null = null;
    if (plan.input && deps.ai) {
      const { text, children, today, asked } = plan.input;
      result = await readAbsenceText(deps.ai, { text, children, today, asked });
    }

    return await withSystemActor(job.tenantId, (tx, ctx) => conclude(tx, ctx, job, deps, plan, result, now), deps.db);
  } catch (e) {
    if (e instanceof TenantNotActiveError) return "tenant_inactive";
    if (!(e instanceof Conflict)) throw e;
    await withSystemActor(job.tenantId, (tx) => deps.jobs.sendInboundProcess(tx, job), deps.db);
    return "nothing_to_do";
  }
};

export const sweepAbsenceConversations: SweepAbsenceConversations = async (tenantId, deps) => {
  const now = (deps.now ?? (() => new Date()))();
  return withSystemActor(
    tenantId,
    async (tx) => {
      // Never read: too old to answer (also everything written before the feature was switched on), or no parent left.
      const unread = and(eq(inboundMessage.status, "received"), lt(inboundMessage.receivedAt, new Date(now.getTime() - DAY_MS)));
      const toStaff = { status: "needs_review" as const, version: sql`${inboundMessage.version} + 1` };
      await tx.update(inboundMessage).set(toStaff).where(unread);
      await tx.update(inboundMessage).set(toStaff).where(and(eq(inboundMessage.status, "received"), isNull(inboundMessage.matchedGuardianId)));

      // The question was switched off after it was filed (#678): a parent who was never asked did not fail to answer.
      // Before the overdue step, or such a wait would end as `no_answer`.
      const [rule] = await rows<{ enabled: boolean }>(tx, sql`select enabled from app_message_rules('absence_follow_up', ${now.toISOString()}::timestamptz)`);
      const unasked = await tx
        .update(absenceConversation)
        .set({ state: "needs_review", reviewReason: "questions_off", reviewDueAt: null, version: sql`${absenceConversation.version} + 1` })
        .where(
          and(
            eq(absenceConversation.state, "awaiting_reply"),
            sql`exists (select 1 from message m
                         where m.message_type = 'absence_follow_up' and m.related_type = 'absence_conversation'
                           and m.related_id = ${absenceConversation.id} and m.occasion = 'q' || ${absenceConversation.followUpsAsked}
                           and (m.status = 'skipped_disabled' or (${!rule.enabled}::boolean and m.status in ('queued', 'held_quiet_hours'))))`,
          ),
        )
        .returning({ id: absenceConversation.id });
      for (const { id } of unasked) await cancelUnsentQuestions(tx, id);

      const overdue = await tx
        .update(absenceConversation)
        .set({ state: "needs_review", reviewReason: "no_answer", reviewDueAt: null, version: sql`${absenceConversation.version} + 1` })
        .where(and(eq(absenceConversation.state, "awaiting_reply"), lte(absenceConversation.reviewDueAt, now)))
        .returning({ id: absenceConversation.id });

      const lost = await tx
        .selectDistinct({ guardianId: inboundMessage.matchedGuardianId })
        .from(inboundMessage)
        .where(and(eq(inboundMessage.status, "received"), lt(inboundMessage.createdAt, new Date(now.getTime() - LOST_JOB_MS))));
      for (const { guardianId } of lost) await deps.jobs.sendInboundProcess(tx, { tenantId, guardianId: guardianId! });
      return { requeued: lost.length, toReview: unasked.length + overdue.length };
    },
    deps.db,
  );
};
