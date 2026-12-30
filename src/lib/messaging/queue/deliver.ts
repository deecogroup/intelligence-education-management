// The delivery pipeline of one message (issue #80, ADR 0011 §1, §3, §3a, §4). Runs in the
// worker for one job `{ tenantId, messageId }`, as the `system` actor of that tenant only
// (withSystemActor): every read goes through RLS of that tenant and the system-only definers of
// 0030/0033, so a job for tenant X never reads tenant Y (#80 AC8).
//
// Steps (each outcome is written to the message row; `message` is the record, pg-boss only the
// transport):
//   1. lock the row; only `queued` and `held_quiet_hours` rows that are due go on;
//   2. related record check (app_message_render_values.related_ok) → `failed` / related_mismatch;
//   3. a student-kind request fans out to the guardians (§3a) → `forwarded` when the student is
//      not a recipient themselves;
//   4. rules (./rules.ts): disabled, recipient, consent, address (the mode and switch are the ones
//      filed with the message, 0143);
//   5. channel configured, render (Zalo template, else SMS) → `failed` / value_missing or
//      template_missing; then staff approval (`waiting_approval` with the rendered text, unless the
//      message was approved already), then quiet hours (ADR 0011 §3i);
//   6. the per-recipient rate check (app_message_recipient_rate, 0045) → `failed` / rate_limited;
//   For `zalo_follow_invite` (#137, ADR 0029 §7): `cancelled` when the parent has been linked meanwhile (or
//      FEATURE_ZALO_LINKING is off), Zalo only (never SMS), and the link code is made in the transaction that sets
//      `sending`, for the phone number read there; when the parent has another number by then, that transaction fails
//      with 40001 and step 1 starts again. Only the channel gets the code; the stored text keeps `/zalo#***`.
//   7. `sending` committed, then the channel call outside any transaction; then `sent`, a Zalo →
//      SMS fallback once, a retry after 1, 5, 30 minutes, or `failed`. A row the sweeper marked
//      `failed` / send_unknown meanwhile (the call outlived messaging.send_unknown_after_minutes)
//      takes the call's late outcome instead, audited as `message.send_resolved` (0045, ADR 0011 §8a).
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor, type MessageApprovalDecision, type MessageError, type MessageSendingMode, type MessageStatus, type MessageTemplateChannel, type MessageType, type Tx } from "@/db";
import { MAX_DELIVERY_ATTEMPTS, nextRetryAt } from "./backoff";
import { PERMANENT_CHANNEL_ERRORS, TERMINAL_CHANNEL_ERRORS, type ChannelAlertKind, type QueueChannel, type QueueChannelResult } from "./channels";
import type { JobSender } from "./jobs";
import { deliverPayload, type DeliverPayload } from "./queues";
import { decideRules, filedRules, rateLimited, type MessageRecipientFacts, type MessageRules, type RecipientRate } from "./rules";
import { mintPortalLink, portalLinkTarget, readPortalOrigin } from "./portal-link";
import { renderMessage, templateValues, type RenderValues } from "./values";
import { PORTAL_LINK_PLACEHOLDER_TOKEN, portalLinkUrl, redactPortalLinkTokens } from "@/lib/auth/portal/link-contract";
import type { MessageSendResolvedOutcome } from "@/lib/audit/actions";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/env";
import { redactLinkCodes, zaloLinkUrl } from "@/lib/messaging/zalo-link/code";
import { createInviteLinkCode, isZaloInviteObsolete } from "@/lib/messaging/zalo-link/links";
import { readZaloReply } from "@/features/absence-messages/reply";
import type { ReplyButton } from "@/features/absence-messages/types";
import { renewalOffer } from "@/features/renewals/offer";
import { readRenewalOfferInputs, readRoundingRule } from "@/features/renewals/offer-read";
import { maskPhone } from "@/lib/phone";
import { placeholders } from "@/lib/messaging/templates/render";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type DeliverDeps = {
  /** Delivery order: Zalo first, then SMS. Empty = no channel configured. */
  channels: readonly QueueChannel[];
  jobs: JobSender;
  now?: () => Date;
  /**
   * The root domain of the portal addresses (`APP_ROOT_DOMAIN`); the origin is
   * `https://<subdomain>.<root>` with the subdomain from app_tenant_subdomain(). Tests only.
   */
  rootDomain?: () => string;
  /** FEATURE_ZALO_LINKING. Tests only. */
  zaloLinking?: () => boolean;
  /** The link token generator (tests only: the real one is random and never stored). */
  generateToken?: () => string;
  /**
   * Told the class name of an unexpected error in the checks or rendering (never its message,
   * which may carry SQL values or text), after the error was recorded as an attempt.
   */
  onUnexpectedError?: (errorName: string) => void;
  /**
   * Told when a channel call shows the platform must act: the center's login was refused
   * (`channel_auth_failed`, ADR 0020 §4) or its balance or quota is used up (`channel_balance`).
   * Ids only; the worker turns it into an alert.
   */
  onChannelAlert?: (alert: { kind: "channel_auth_failed" | ChannelAlertKind; tenantId: string }) => void;
  /** Tests only: the database (defaults to the app pool). */
  db?: Db;
};

export type DeliverOutcome =
  | "tenant_inactive"
  | "not_found"
  | "not_due"
  | "not_pending"
  | "rescheduled"
  | "held_quiet_hours"
  | "waiting_approval"
  | "retry_scheduled"
  | Extract<MessageStatus, "sent" | "failed" | "skipped_no_consent" | "skipped_disabled" | "forwarded" | "cancelled">;

type Row = {
  id: string;
  branch_id: string;
  message_type: MessageType;
  recipient_kind: "guardian" | "student";
  student_id: string | null;
  params: unknown;
  status: MessageStatus;
  send_after: Date | string;
  attempts: number;
  template_id: string | null;
  default_template_id: string | null;
  last_error_code: MessageError | null;
  /** Stamped when the message was filed (0143); null for rows filed before. */
  rule_sending_mode: MessageSendingMode | null;
  rule_enabled: boolean | null;
  approval_decision: MessageApprovalDecision | null;
};

/** How often the first transaction is run again after a serialization failure (the invitation's phone check). */
const MAX_SERIALIZATION_TRIES = 3;

/** A Zalo link code as `render` checks it before one is made: the shape and length of a real one. */
const PLACEHOLDER_LINK_CODE = "LK-2222-2222-2222";

/** What a message row keeps of a rendered text: no sign-in token, and no Zalo link code. */
function storedTextOf(type: MessageType, text: string): string {
  const redacted = redactPortalLinkTokens(text);
  return type === "zalo_follow_invite" ? redactLinkCodes(redacted) : redacted;
}

const sqlState = (e: unknown): string | undefined => (e as { cause?: { code?: string } } | null)?.cause?.code;

/** Message types that may answer a parent's Zalo message (#136). */
const ANSWER_TYPES: ReadonlySet<MessageType> = new Set(["absence_follow_up", "absence_confirmation"]);

type Template = {
  source: "tenant" | "default";
  id: string;
  revision: number;
  body: string;
  zalo_template_id: string | null;
};

/**
 * A rendered text ready for one channel. `text` is what the channel gets (it may carry a link
 * token or a Zalo link code); `storedText` is what the message row keeps (both redacted,
 * message_no_link_token_check and message_no_zalo_link_code_check).
 */
type Attempt = {
  channel: QueueChannel;
  template: Template;
  text: string;
  storedText: string;
  /** The template's placeholder values by name, for a channel that fills its own template (Zalo ZNS). */
  params: Record<string, string>;
};

/** The values of the placeholders a body uses (renderMessage has checked that all are filled). */
function paramsOf(body: string, values: ReturnType<typeof templateValues>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of placeholders(body)) {
    const v = (values as Record<string, string | null | undefined>)[name];
    if (typeof v === "string") out[name] = v;
  }
  return out;
}

/**
 * What a late outcome may record on a row the sweeper already marked `send_unknown`: message_guard
 * (0045) takes only these (0162 left it alone). Null = leave the row as it is (the call told
 * nothing more than the sweeper knew).
 */
function lateOutcome(result: QueueChannelResult): MessageSendResolvedOutcome | null {
  if (result.ok) return "sent";
  switch (result.error) {
    case "invalid_phone":
    case "fake_phone_refused":
    case "send_failed":
    case "rejected":
      return result.error;
    case "template_missing":
    case "channel_not_configured":
      return "rejected";
    case "channel_auth_failed":
    case "send_unknown":
      return null;
  }
}

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

async function lockRow(tx: Tx, id: string): Promise<Row | undefined> {
  const [r] = await rows<Row>(
    tx,
    sql`select id, branch_id, message_type, recipient_kind, student_id, params, status, send_after, attempts, template_id,
               default_template_id, last_error_code, rule_sending_mode, rule_enabled, approval_decision
          from message where id = ${id} for update`,
  );
  return r;
}

async function renderValues(tx: Tx, id: string): Promise<RenderValues | undefined> {
  const [r] = await rows<{
    related_ok: boolean;
    cancelled: boolean | null;
    center_name: string | null;
    student_name: string | null;
    class_name: string | null;
    branch_name: string | null;
    session_starts_at: string | null;
    previous_starts_at: string | null;
    due_date: string | null;
    absence_from: string | null;
    absence_to: string | null;
    course_name: string | null;
    amount_due_vnd: string | null;
    payment_due_date: string | null;
    sessions_left: number | null;
    portal_account_id: string | null;
    class_session_id: string | null;
    change_kind: string | null;
    change_count: number | null;
    room_name: string | null;
    previous_class_name: string | null;
    exercise_count: number | null;
    exercise_titles: string[] | null;
  }>(
    tx,
    sql`select related_ok, cancelled, center_name, student_name, class_name, branch_name,
               to_char(session_starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as session_starts_at,
               to_char(previous_starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as previous_starts_at,
               due_date::text as due_date, absence_from::text as absence_from, absence_to::text as absence_to,
               course_name, amount_due_vnd::text as amount_due_vnd, payment_due_date::text as payment_due_date,
               sessions_left, portal_account_id, class_session_id, change_kind, change_count, room_name,
               previous_class_name, exercise_count, exercise_titles
          from app_message_render_values(${id})`,
  );
  if (!r) return undefined;
  return {
    relatedOk: r.related_ok,
    cancelled: r.cancelled === true,
    centerName: r.center_name,
    studentName: r.student_name,
    className: r.class_name,
    branchName: r.branch_name,
    sessionStartsAt: r.session_starts_at,
    previousStartsAt: r.previous_starts_at,
    dueDate: r.due_date,
    absenceFrom: r.absence_from,
    absenceTo: r.absence_to,
    courseName: r.course_name,
    amountDueVnd: r.amount_due_vnd === null ? null : Number(r.amount_due_vnd),
    paymentDueDate: r.payment_due_date,
    sessionsLeft: r.sessions_left,
    portalAccountId: r.portal_account_id,
    classSessionId: r.class_session_id,
    changeKind: r.change_kind,
    changeCount: r.change_count,
    roomName: r.room_name,
    previousClassName: r.previous_class_name,
    exerciseCount: r.exercise_count,
    exerciseTitles: r.exercise_titles,
  };
}

/**
 * The renewal reminder's price facts (issue #128), computed at pickup in the system transaction,
 * with the very rules of the enrol form (renewalOffer). Nothing is stored: a null offer (the
 * course cannot be priced) leaves the values empty so the text fails with value_missing. The
 * text never carries a reason for a discount or a sibling's name (defaults row 340).
 */
async function withRenewalOffer(tx: Tx, messageId: string, values: RenderValues): Promise<RenderValues> {
  const [m] = await rows<{ related_id: string | null }>(tx, sql`select related_id from message where id = ${messageId}`);
  if (!m?.related_id) return values;
  const inputs = await readRenewalOfferInputs(tx, m.related_id);
  if (!inputs) return values;
  const offer = renewalOffer(inputs, await readRoundingRule(tx));
  return {
    ...values,
    sessionsLeft: inputs.sessionsLeft,
    courseEndsOn: inputs.endsOn,
    nextCourseName: offer?.offerCourseName ?? null,
    amountDueVnd: offer ? offer.amountVnd : null,
    offerFrom: offer?.offerFrom ?? null,
    offerTo: offer?.offerTo ?? null,
    offerOpensLater: offer?.opensLater ?? false,
  };
}

async function recipientFacts(tx: Tx, id: string): Promise<MessageRecipientFacts | undefined> {
  const [r] = await rows<{
    phone: string | null;
    linked: boolean | null;
    in_branch: boolean | null;
    recipient_allowed: boolean | null;
    message_recipient: MessageRecipientFacts["messageRecipient"];
    messages_consent: MessageRecipientFacts["messagesConsent"];
  }>(
    tx,
    sql`select phone, linked, in_branch, recipient_allowed, message_recipient, messages_consent
          from app_message_recipient(${id})`,
  );
  if (!r) return undefined;
  return {
    phone: r.phone,
    linked: r.linked === true,
    inBranch: r.in_branch === true,
    recipientAllowed: r.recipient_allowed === true,
    messageRecipient: r.message_recipient,
    messagesConsent: r.messages_consent,
  };
}

async function messageRules(tx: Tx, type: MessageType, now: Date): Promise<MessageRules | undefined> {
  const [r] = await rows<{ sending_mode: MessageRules["sendingMode"]; enabled: boolean; time_zone: string; quiet_until: Date | string | null }>(
    tx,
    sql`select sending_mode, enabled, time_zone, quiet_until from app_message_rules(${type}, ${ts(now)})`,
  );
  if (!r) return undefined;
  return {
    sendingMode: r.sending_mode,
    enabled: r.enabled,
    timeZone: r.time_zone,
    quietUntil: r.quiet_until === null ? null : new Date(r.quiet_until),
  };
}

/** The per-recipient rate check's facts (0045, ADR 0011 §3): a count and the two settings. */
async function recipientRate(tx: Tx, id: string, at: Date): Promise<RecipientRate | undefined> {
  const [r] = await rows<{ recent_count: number; max_per_recipient: number; window_hours: number }>(
    tx,
    sql`select recent_count, max_per_recipient, window_hours from app_message_recipient_rate(${id}, ${ts(at)})`,
  );
  if (!r) return undefined;
  return { recentCount: r.recent_count, maxPerRecipient: r.max_per_recipient, windowHours: r.window_hours };
}

/** The center's active override for a type and channel, else the active built-in (ADR 0011 §2). */
async function activeTemplate(tx: Tx, type: MessageType, channel: MessageTemplateChannel): Promise<Template | undefined> {
  const [r] = await rows<Template>(
    tx,
    sql`select * from (
          select 'tenant' as source, id, revision, body, zalo_template_id, 0 as rank
            from message_template where message_type = ${type} and channel = ${channel} and active
          union all
          select 'default', id, revision, body, zalo_template_id, 1
            from message_template_default where message_type = ${type} and channel = ${channel} and active
        ) t order by rank limit 1`,
  );
  return r;
}

/** Route of the template the previous attempt used (a retry after a fallback stays on SMS). */
async function previousRoute(tx: Tx, row: Row): Promise<MessageTemplateChannel | null> {
  if (row.attempts === 0) return null;
  const q = row.template_id
    ? sql`select channel from message_template where id = ${row.template_id}`
    : row.default_template_id
      ? sql`select channel from message_template_default where id = ${row.default_template_id}`
      : null;
  if (!q) return null;
  const [r] = await rows<{ channel: MessageTemplateChannel }>(tx, q);
  return r?.channel ?? null;
}

async function setStatus(tx: Tx, id: string, status: "skipped_disabled" | "skipped_no_consent" | "forwarded" | "waiting_approval" | "cancelled") {
  await tx.execute(sql`update message set status = ${status} where id = ${id}`);
}

/** Holds the message for staff approval with the text the family would get (link redacted) and its template. */
async function setWaitingApproval(tx: Tx, id: string, a: Attempt) {
  await tx.execute(
    sql`update message
           set status = 'waiting_approval',
               template_id = ${a.template.source === "tenant" ? a.template.id : null},
               default_template_id = ${a.template.source === "default" ? a.template.id : null},
               template_revision = ${a.template.revision}, rendered_text = ${a.storedText}
         where id = ${id}`,
  );
}

async function setFailed(tx: Tx, id: string, error: MessageError) {
  await tx.execute(sql`update message set status = 'failed', last_error_code = ${error} where id = ${id}`);
}

async function setSending(tx: Tx, id: string, a: Attempt, attempts: number, now: Date, phone: string) {
  await tx.execute(
    sql`update message
           set status = 'sending', channel = ${a.channel.name},
               template_id = ${a.template.source === "tenant" ? a.template.id : null},
               default_template_id = ${a.template.source === "default" ? a.template.id : null},
               template_revision = ${a.template.revision}, rendered_text = ${a.storedText},
               attempts = ${attempts}, last_attempt_at = ${ts(now)},
               recipient_phone_masked = ${maskPhone(phone)}
         where id = ${id}`,
  );
}

/**
 * Renders the text for each configured channel in order, from `firstRoute` on. A route whose
 * template is missing or whose values are incomplete is passed over (a Zalo text with a link
 * when no link can be built goes by SMS); the error of the last route tried is returned when
 * none renders.
 */
async function prepareAttempts(
  tx: Tx,
  type: MessageType,
  channels: readonly QueueChannel[],
  firstRoute: MessageTemplateChannel | null,
  valuesFor: (used: readonly string[]) => Promise<ReturnType<typeof templateValues>>,
): Promise<{ attempts: Attempt[]; error: "template_missing" | "value_missing" | null }> {
  const from = firstRoute ? channels.findIndex((c) => c.route === firstRoute) : 0;
  const attempts: Attempt[] = [];
  let error: "template_missing" | "value_missing" | null = null;
  for (const channel of channels.slice(Math.max(0, from))) {
    const template = await activeTemplate(tx, type, channel.route);
    if (!template) {
      error ??= "template_missing";
      continue;
    }
    const values = await valuesFor(placeholders(template.body));
    const r = renderMessage(template.body, values);
    if (!r.ok) {
      error = "value_missing";
      continue;
    }
    attempts.push({ channel, template, text: r.text, storedText: storedTextOf(type, r.text), params: paramsOf(template.body, values) });
  }
  return { attempts, error: attempts.length ? null : (error ?? "template_missing") };
}

/**
 * Processes one delivery job. Safe to run twice for one message (sweeper, pg-boss retry): the
 * row lock and status check let only one run act, and every write is a status transition that
 * message_guard allows.
 */
export async function deliverMessage(job: DeliverPayload, deps: DeliverDeps): Promise<DeliverOutcome> {
  const payload = deliverPayload(job.tenantId, job.messageId);
  const now = deps.now ?? (() => new Date());
  const { tenantId, messageId } = payload;

  // Phase 1: checks, fan-out, rules and rendering; `sending` committed before any channel call.
  type Reply = { zaloUserId: string | null; buttons: ReplyButton[] };
  type Planned = { attempts: Attempt[]; attemptNo: number; phone: string; reply: Reply | null };
  let planned: Planned | DeliverOutcome;
  // One run of the first transaction: everything up to `sending`.
  const plan = () =>
    withSystemActor(
      tenantId,
      async (tx): Promise<Planned | DeliverOutcome> => {
        const at = now();
        const row = await lockRow(tx, messageId);
        if (!row) return "not_found";
        if (row.status !== "queued" && row.status !== "held_quiet_hours") return "not_pending";
        const sendAfter = new Date(row.send_after);
        if (sendAfter.getTime() > at.getTime()) {
          // Early (a job sent before its row was rescheduled): make sure one waits for the time.
          await deps.jobs.sendDeliver(tx, payload, sendAfter);
          return "not_due";
        }

        const read = await renderValues(tx, messageId);
        if (!read) return "not_found";
        let values: RenderValues = read;
        if (!values.relatedOk) {
          await setFailed(tx, messageId, "related_mismatch");
          return "failed";
        }
        if (values.cancelled) {
          // Not due any more (0037, defaults row 97): nothing is sent, and a later change of the
          // mark does not revive it (one notice per session and student).
          await setStatus(tx, messageId, "cancelled");
          return "cancelled";
        }
        const invite = row.message_type === "zalo_follow_invite";
        // Linked meanwhile: nothing to invite to. With the switch off the page behind the link does not exist.
        if (invite && (!(deps.zaloLinking ?? (() => env().FEATURE_ZALO_LINKING === "on"))() || (await isZaloInviteObsolete(tx, messageId)))) {
          await setStatus(tx, messageId, "cancelled");
          return "cancelled";
        }
        if (row.message_type === "renewal_reminder") values = await withRenewalOffer(tx, messageId, values);
        const recipient = await recipientFacts(tx, messageId);
        if (!recipient) return "not_found";

        // Fan-out of a student request to the guardians (ADR 0011 §3a), before the rules.
        if (row.recipient_kind === "student") {
          const guardians = await rows<{ guardian_id: string }>(
            tx,
            sql`select guardian_id from app_message_family_guardians(${messageId})`,
          );
          for (const g of guardians) {
            const inserted = await rows<{ id: string }>(
              tx,
              sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                                       related_type, related_id, occasion, params, send_after, requested_by,
                                       rule_sending_mode, rule_enabled)
                  select m.tenant_id, m.branch_id, m.message_type, 'guardian', m.student_id, ${g.guardian_id},
                         m.related_type, m.related_id, m.occasion, m.params, m.send_after, m.requested_by,
                         m.rule_sending_mode, m.rule_enabled
                    from message m where m.id = ${messageId}
                  on conflict do nothing
                  returning id`,
            );
            for (const r of inserted) await deps.jobs.sendDeliver(tx, deliverPayload(tenantId, r.id));
          }
          // Only a request nothing was attempted for can be `forwarded` (message_forwarded_check).
          if (guardians.length > 0 && recipient.messageRecipient === "parent" && row.attempts === 0) {
            await setStatus(tx, messageId, "forwarded");
            return "forwarded";
          }
        }

        const current = await messageRules(tx, row.message_type, at);
        if (!current) return "not_found";
        // The mode and switch filed with the message, not today's (0143, ADR 0011 §3i).
        const rules = filedRules(current, { ruleSendingMode: row.rule_sending_mode, ruleEnabled: row.rule_enabled });
        // An answer to a parent's own Zalo message (#136): to the user who wrote, at once while they are there.
        const reply = ANSWER_TYPES.has(row.message_type)
          ? await readZaloReply(tx, messageId, { now: at, rootDomain: deps.rootDomain })
          : null;
        const decision = decideRules(row.message_type, rules, recipient, row.approval_decision === "approved", reply?.fresh ?? false);
        switch (decision.kind) {
          case "skip":
            await setStatus(tx, messageId, decision.status);
            return decision.status;
          case "fail":
            await setFailed(tx, messageId, decision.error);
            return "failed";
        }

        // A question has no other way than Zalo to the user who wrote: an SMS has no buttons and no answer. An
        // invitation to follow on Zalo goes by Zalo only (ADR 0029 §7), whatever SMS text a center might hold.
        const zaloChannels = deps.channels.filter((c) => c.route === "zalo");
        const channels = invite
          ? zaloChannels
          : row.message_type !== "absence_follow_up"
            ? deps.channels
            : reply?.zaloUserId
              ? zaloChannels
              : [];
        if (channels.length === 0) {
          await setFailed(tx, messageId, "channel_not_configured");
          return "failed";
        }
        // The address for `{lien_ket}` is read only when a template of this send uses it. The render
        // check uses a placeholder link of the longest signed form (`<origin>/l/` + 43 characters),
        // so a length failure is found before anything is minted and stores nothing; the signed link
        // is minted below, right before sending.
        let origin: string | null | undefined;
        const readOrigin = async () =>
          (origin ??= await readPortalOrigin(tx, (deps.rootDomain ?? (() => env().APP_ROOT_DOMAIN))()));
        const valuesWith = (link: string | null, zaloLink: string | null = null) =>
          templateValues(values, { recipientKind: row.recipient_kind, timeZone: rules.timeZone, params: row.params, link, zaloLink });
        // A retry after a fallback goes on with SMS: the fallback happens once per message.
        const prev = row.last_error_code ? await previousRoute(tx, row) : null;
        const { attempts, error } = await prepareAttempts(tx, row.message_type, channels, prev, async (used) => {
          const zalo = used.includes("lien_ket_zalo");
          if (!used.includes("lien_ket") && !zalo) return valuesWith(null);
          const o = await readOrigin();
          return valuesWith(
            o ? portalLinkUrl(o, PORTAL_LINK_PLACEHOLDER_TOKEN) : null,
            o && zalo ? zaloLinkUrl(o, PLACEHOLDER_LINK_CODE) : null,
          );
        });
        if (error) {
          await setFailed(tx, messageId, error);
          return "failed";
        }

        // Staff approval comes after the rendering, so the approver reads what the family would get
        // and a message that would fail anyway never reaches the queue (ADR 0011 §3i).
        if (decision.kind === "approval") {
          await setWaitingApproval(tx, messageId, attempts[0]);
          return "waiting_approval";
        }

        if (decision.kind === "hold") {
          await tx.execute(
            sql`update message set status = 'held_quiet_hours', send_after = ${ts(decision.until)} where id = ${messageId}`,
          );
          await deps.jobs.sendDeliver(tx, payload, decision.until);
          return "held_quiet_hours";
        }

        // decideRules fails `no_address` without a phone; guard it here rather than assume it.
        const phone = recipient.phone;
        if (!phone) {
          await setFailed(tx, messageId, "no_address");
          return "failed";
        }
        // The per-recipient rate check (ADR 0011 §3, defaults row 107), right before the call so a
        // quiet-hours hold or a failed render never counts against it. A soft cap: two jobs for one
        // phone running at once may both pass.
        const rate = await recipientRate(tx, messageId, at);
        if (!rate) return "not_found";
        if (rateLimited(rate)) {
          await setFailed(tx, messageId, "rate_limited");
          await writeAudit(tx, {
            action: "message.rate_limited",
            entityType: "message",
            entityId: messageId,
            branchId: row.branch_id,
            actor: { type: "system" },
            metadata: { recentCount: rate.recentCount, maxCount: rate.maxPerRecipient, windowHours: rate.windowHours },
          });
          return "failed";
        }
        // One link for this attempt, shared by the texts that carry `{lien_ket}` (a retry runs this
        // again and the new link ends the earlier one). Only the channel gets the token.
        if (origin && attempts.some((a) => placeholders(a.template.body).includes("lien_ket"))) {
          const signed = valuesWith(await mintPortalLink(tx, messageId, portalLinkTarget(row.message_type, values.classSessionId, row.student_id), origin, deps.generateToken));
          for (const a of attempts) {
            if (!placeholders(a.template.body).includes("lien_ket")) continue;
            const r = renderMessage(a.template.body, signed);
            if (!r.ok) {
              await setFailed(tx, messageId, "value_missing");
              return "failed";
            }
            a.text = r.text;
            a.storedText = storedTextOf(row.message_type, r.text);
            a.params = paramsOf(a.template.body, signed);
          }
        }
        // The invitation's code, in this very transaction and for this phone number (40001 when it changed). A
        // retry runs this again and the new code ends the earlier one.
        const zaloAttempts = attempts.filter((a) => placeholders(a.template.body).includes("lien_ket_zalo"));
        if (invite && zaloAttempts.length > 0) {
          const made = origin ? await createInviteLinkCode(tx, { messageId, phone }) : null;
          if (!made) {
            await setStatus(tx, messageId, "cancelled");
            return "cancelled";
          }
          const signed = valuesWith(null, zaloLinkUrl(origin!, made.code));
          for (const a of zaloAttempts) {
            const r = renderMessage(a.template.body, signed);
            if (!r.ok) {
              // Cannot happen after the check with a code of the same length; roll the code back with the rest.
              throw new Error("the invitation no longer renders");
            }
            a.text = r.text;
            a.storedText = storedTextOf(row.message_type, r.text);
            a.params = paramsOf(a.template.body, signed);
          }
        }
        const attemptNo = row.attempts + 1;
        await setSending(tx, messageId, attempts[0], attemptNo, at, phone);
        return { attempts, attemptNo, phone, reply };
      },
      deps.db,
    );
  for (let tries = 1; ; tries++) {
    try {
      planned = await plan();
      break;
    } catch (e) {
      // Rolled back as a whole: run it again from reading the message and the parent.
      if (sqlState(e) === "40001" && tries < MAX_SERIALIZATION_TRIES) continue;
      if (e instanceof TenantNotActiveError) return "tenant_inactive";
      const recorded = await recordUnexpectedError(payload, deps, now).catch(() => null);
      if (!recorded) throw e;
      deps.onUnexpectedError?.(e instanceof Error ? e.constructor.name : typeof e);
      return recorded;
    }
  }
  if (typeof planned === "string") return planned;

  // Phase 2: channel calls outside any transaction; each outcome in its own transaction.
  const { attempts, attemptNo, phone, reply } = planned;
  for (let i = 0; i < attempts.length; i++) {
    const a = attempts[i];
    let result: QueueChannelResult;
    try {
      result = await a.channel.send({
        tenantId,
        messageId,
        phone,
        text: a.text,
        zaloTemplateId: a.template.zalo_template_id,
        params: a.params,
        zaloUserId: a.channel.route === "zalo" ? (reply?.zaloUserId ?? null) : null,
        ...(a.channel.route === "zalo" && reply?.buttons.length ? { buttons: reply.buttons } : {}),
      });
    } catch {
      // Provider errors may echo the text: never keep or rethrow them.
      result = { ok: false, error: "send_failed" };
    }
    if (!result.ok) {
      if (result.error === "channel_auth_failed") deps.onChannelAlert?.({ kind: "channel_auth_failed", tenantId });
      if (result.alert) deps.onChannelAlert?.({ kind: result.alert, tenantId });
    }
    const fallback = !result.ok && PERMANENT_CHANNEL_ERRORS.has(result.error) && a.channel.route === "zalo" ? attempts[i + 1] : undefined;
    const outcome = await withSystemActor(
      tenantId,
      async (tx): Promise<DeliverOutcome | "fallback"> => {
        const at = now();
        const row = await lockRow(tx, messageId);
        if (!row || row.attempts !== attemptNo) return "not_pending";
        if (row.status === "failed" && row.last_error_code === "send_unknown") {
          // The sweeper gave up on this call (0045, ADR 0011 §8a): record what it reports now,
          // without a fallback or a retry (message_guard admits this one change of a final row),
          // and audit the resolution next to the sweeper's `message.send_unknown`.
          const resolved = lateOutcome(result);
          // Nothing the guard admits (the login was refused, or no answer again): the row stays as it is.
          if (resolved === null) return "failed";
          if (result.ok) {
            await tx.execute(
              sql`update message
                     set status = 'sent', sent_at = ${ts(at)}, cost_vnd = ${result.costVnd},
                         provider_message_id = ${result.providerMessageId}
                   where id = ${messageId}`,
            );
          } else {
            await tx.execute(sql`update message set last_error_code = ${resolved} where id = ${messageId}`);
          }
          await writeAudit(tx, {
            action: "message.send_resolved",
            entityType: "message",
            entityId: messageId,
            branchId: row.branch_id,
            actor: { type: "system" },
            metadata: { channel: a.channel.name, attempt: attemptNo, outcome: resolved },
          });
          return result.ok ? "sent" : "failed";
        }
        if (row.status !== "sending") return "not_pending";
        if (result.ok) {
          await tx.execute(
            sql`update message
                   set status = 'sent', sent_at = ${ts(at)}, cost_vnd = ${result.costVnd},
                       provider_message_id = ${result.providerMessageId}
                 where id = ${messageId}`,
          );
          return "sent";
        }
        if (fallback) {
          // Permanent Zalo failure: the SMS text, once, within the same attempt.
          await tx.execute(sql`update message set last_error_code = ${result.error} where id = ${messageId}`);
          await setSending(tx, messageId, fallback, attemptNo, at, phone);
          return "fallback";
        }
        // No retry for a permanent refusal, a refused login or an unknown outcome (ADR 0020 §5).
        const retryAt = PERMANENT_CHANNEL_ERRORS.has(result.error) || TERMINAL_CHANNEL_ERRORS.has(result.error) ? null : nextRetryAt(attemptNo, at);
        if (retryAt && attemptNo < MAX_DELIVERY_ATTEMPTS) {
          await tx.execute(
            sql`update message set status = 'queued', send_after = ${ts(retryAt)}, last_error_code = ${result.error}
                 where id = ${messageId}`,
          );
          await deps.jobs.sendDeliver(tx, deliverPayload(tenantId, messageId), retryAt);
          return "retry_scheduled";
        }
        await setFailed(tx, messageId, result.error);
        if (result.error === "send_unknown") {
          // Same audit entry as the sweeper's (ADR 0011 §8a), so these rows are not missing from the log.
          await writeAudit(tx, {
            action: "message.send_unknown",
            entityType: "message",
            entityId: messageId,
            branchId: row.branch_id,
            actor: { type: "system" },
            metadata: { channel: a.channel.name, attempt: attemptNo },
          });
        }
        return "failed";
      },
      deps.db,
    );
    if (outcome !== "fallback") return outcome;
  }
  // Unreachable: the last attempt never gets a fallback (`attempts[i + 1]` is undefined), so the
  // loop always returns. Kept for the type checker.
  return "not_pending";
}

/**
 * Bounds a message whose checks or rendering always throw (a render bug, a bad time zone
 * setting): without this, pg-boss's retry and then the sweeper would run it every minute for
 * ever. The error is recorded as a delivery attempt on the row, with the channel-failure
 * schedule (./backoff.ts): back to `queued` 1, 5 and 30 minutes later, and `failed` after
 * MAX_DELIVERY_ATTEMPTS, with code `internal_error` (0045; `send_failed` before). Only rows
 * still `queued`/`held_quiet_hours` are touched; returns null when nothing was recorded (row
 * gone or not pending, tenant inactive, database down), and the caller rethrows the original.
 */
async function recordUnexpectedError(
  payload: DeliverPayload,
  deps: DeliverDeps,
  now: () => Date,
): Promise<"retry_scheduled" | "failed" | null> {
  const { tenantId, messageId } = payload;
  return withSystemActor(
    tenantId,
    async (tx) => {
      const at = now();
      const row = await lockRow(tx, messageId);
      if (!row || (row.status !== "queued" && row.status !== "held_quiet_hours")) return null;
      const attemptNo = row.attempts + 1;
      const retryAt = attemptNo < MAX_DELIVERY_ATTEMPTS ? nextRetryAt(attemptNo, at) : null;
      if (retryAt) {
        await tx.execute(
          sql`update message
                 set status = 'queued', send_after = ${ts(retryAt)}, attempts = ${attemptNo},
                     last_attempt_at = ${ts(at)}, last_error_code = 'internal_error'
               where id = ${messageId}`,
        );
        await deps.jobs.sendDeliver(tx, payload, retryAt);
        return "retry_scheduled";
      }
      await tx.execute(
        sql`update message
               set status = 'failed', attempts = ${attemptNo}, last_attempt_at = ${ts(at)},
                   last_error_code = 'internal_error'
             where id = ${messageId}`,
      );
      return "failed";
    },
    deps.db,
  );
}
