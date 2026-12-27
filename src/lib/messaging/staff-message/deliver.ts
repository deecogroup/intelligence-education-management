// Delivery of one staff email (issue #178, ADR 0011 §9). Runs in the worker for a job
// `{ tenantId, staffMessageId }`, as the `system` actor of that tenant only (withSystemActor), so
// a job for tenant X never reads tenant Y. `staff_message` is the record, pg-boss the transport.
//
//   1. lock the row; only `queued` rows that are due go on;
//   2. the recipient (app_staff_message_recipient): no row stops; a login whose status no longer
//      admits the type -> `failed` / recipient_not_allowed;
//   3. no email channel configured -> `failed` / channel_not_configured (final);
//   4. `sending` committed together with the minted link (the consumer's token row), or with the
//      figures of a type that has a registered renderer (the weekly summary, ADR 0023 §5: a renderer
//      answering null means the message is no longer wanted -> `cancelled`), then the email is
//      sent outside any transaction;
//   5. `sent`; a permanent driver error -> `failed`; a transient one -> back to `queued` 1, 5, 30
//      minutes later (../queue/backoff.ts) with a new job, `failed` after the last attempt. An
//      unexpected error is recorded as an attempt with `internal_error`, same schedule. A row the
//      sweeper marked `failed` / send_unknown meanwhile takes the call's late outcome once.
// The address, the text and the link are never stored, logged or returned.
import { sql } from "drizzle-orm";
import {
  TenantNotActiveError,
  withSystemActor,
  type StaffMessageChannel,
  type StaffMessageError,
  type StaffMessageType,
  type Tx,
} from "@/db";
import { getEmailChannel } from "@/lib/messaging/email/channels";
import { renderStaffEmail, type StaffEmailType } from "@/lib/messaging/email/template";
import { isPermanentEmailError, type EmailChannel, type EmailChannelResult } from "@/lib/messaging/email/types";
import { MAX_DELIVERY_ATTEMPTS, nextRetryAt } from "../queue/backoff";
import { staffMessagePayload, type StaffMessagePayload } from "../queue/queues";
import type { StaffJobSender } from "./jobs";
import { mintStaffLink, type StaffLinkMinters } from "./minters";
import { staffEmailRendererFor, type StaffEmailRenderers } from "./renderers";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type StaffDeliverDeps = {
  jobs: StaffJobSender;
  now?: () => Date;
  /** The email channel, null when none is configured. Defaults to getEmailChannel() (EMAIL_DRIVER). */
  getChannel?: () => EmailChannel | null;
  /** Tests only: the minters to use instead of the registered ones. */
  minters?: StaffLinkMinters;
  /** Tests only: the renderers to use instead of the registered ones. */
  renderers?: StaffEmailRenderers;
  /** Told the class name of an unexpected error (never its message), after it was recorded as an attempt. */
  onUnexpectedError?: (errorName: string, error: unknown) => void;
  /** Tests only: the database (defaults to the app pool). */
  db?: Db;
};

export type StaffDeliverOutcome =
  | "tenant_inactive"
  | "not_found"
  | "not_due"
  | "not_pending"
  | "cancelled"
  | "retry_scheduled"
  | "sent"
  | "failed";

type Row = {
  id: string;
  message_type: StaffMessageType;
  status: string;
  send_after: Date | string;
  attempts: number;
  period_start: string | null;
  last_error_code: StaffMessageError | null;
};

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

async function lockRow(tx: Tx, id: string): Promise<Row | undefined> {
  const [r] = await rows<Row>(
    tx,
    sql`select id, message_type, status, send_after, attempts, period_start::text as period_start, last_error_code from staff_message where id = ${id} for update`,
  );
  return r;
}

async function setFailed(tx: Tx, id: string, error: StaffMessageError) {
  await tx.execute(sql`update staff_message set status = 'failed', last_error_code = ${error} where id = ${id}`);
}

/** Thrown inside the planning transaction for a missing minter: final, not retried. */
class NoMinterError extends Error {}

export async function deliverStaffMessage(job: StaffMessagePayload, deps: StaffDeliverDeps): Promise<StaffDeliverOutcome> {
  const payload = staffMessagePayload(job.tenantId, job.staffMessageId);
  const now = deps.now ?? (() => new Date());
  const { tenantId, staffMessageId: id } = payload;

  type Planned = { channel: EmailChannel; attemptNo: number; to: string; subject: string; text: string };
  let planned: Planned | StaffDeliverOutcome;
  try {
    planned = await withSystemActor(
      tenantId,
      async (tx): Promise<Planned | StaffDeliverOutcome> => {
        const at = now();
        const row = await lockRow(tx, id);
        if (!row) return "not_found";
        if (row.status !== "queued") return "not_pending";
        const sendAfter = new Date(row.send_after);
        if (sendAfter.getTime() > at.getTime()) {
          // Early (a job sent before its row was rescheduled): make sure one waits for the time.
          await deps.jobs.sendStaffDeliver(tx, payload, sendAfter);
          return "not_due";
        }
        const [recipient] = await rows<{
          message_type: StaffMessageType;
          email: string;
          recipient_allowed: boolean;
          center_name: string;
        }>(tx, sql`select message_type, email, recipient_allowed, center_name from app_staff_message_recipient(${id})`);
        if (!recipient) return "not_found";
        if (!recipient.recipient_allowed) {
          await setFailed(tx, id, "recipient_not_allowed");
          return "failed";
        }
        const channel = (deps.getChannel ?? (() => getEmailChannel()))();
        if (!channel) {
          await setFailed(tx, id, "channel_not_configured");
          return "failed";
        }
        // A type with a renderer builds its text from figures read now; otherwise a link is minted. Either way it
        // happens in this transaction: committed with `sending`, rolled back with any error.
        const renderer = staffEmailRendererFor(row.message_type, deps.renderers);
        let email: { subject: string; text: string };
        if (renderer) {
          const rendered = await renderer(
            { id, tenantId, centerName: recipient.center_name, periodStart: row.period_start },
            tx,
          );
          if (!rendered) {
            // No longer wanted (switched off, or a newer week has ended): never sent.
            await tx.execute(sql`update staff_message set status = 'cancelled' where id = ${id}`);
            return "cancelled";
          }
          email = rendered;
        } else {
          const minted = await mintStaffLink(row.message_type, id, tx, deps.minters);
          if (!minted) throw new NoMinterError();
          email = renderStaffEmail({
            locale: "vi",
            type: row.message_type as StaffEmailType,
            centerName: recipient.center_name,
            link: minted.link,
            validity: minted.validity,
          });
        }
        const { subject, text } = email;
        const attemptNo = row.attempts + 1;
        const channelName: StaffMessageChannel = channel.name === "fake" ? "fake" : "email";
        await tx.execute(
          sql`update staff_message
                 set status = 'sending', channel = ${channelName}, attempts = ${attemptNo}, last_attempt_at = ${ts(at)}
               where id = ${id}`,
        );
        return { channel, attemptNo, to: recipient.email, subject, text };
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return "tenant_inactive";
    const noMinter = e instanceof NoMinterError;
    const recorded = await recordUnexpectedError(payload, deps, now, noMinter).catch(() => null);
    if (!recorded) throw e;
    deps.onUnexpectedError?.(e instanceof Error ? e.constructor.name : typeof e, e);
    return recorded;
  }
  if (typeof planned === "string") return planned;

  // The channel call is outside any transaction; its outcome is written in its own one.
  const { channel, attemptNo, to, subject, text } = planned;
  let result: EmailChannelResult;
  try {
    result = await channel.send({ tenantId, to, subject, text });
  } catch {
    // Provider errors may echo the address or text: never keep or rethrow them.
    result = { ok: false, error: "send_failed" };
  }
  return withSystemActor(
    tenantId,
    async (tx): Promise<StaffDeliverOutcome> => {
      const at = now();
      const row = await lockRow(tx, id);
      if (!row || row.attempts !== attemptNo) return "not_pending";
      if (row.status === "failed" && row.last_error_code === "send_unknown") {
        // The sweeper gave up on this call (ADR 0011 §8a): record what it reports now, once,
        // without a retry (staff_message_guard admits this one change of a final row).
        if (result.ok) {
          await tx.execute(
            sql`update staff_message
                   set status = 'sent', sent_at = ${ts(at)}, cost_vnd = ${result.costVnd}, provider_message_id = ${result.providerMessageId}
                 where id = ${id}`,
          );
          return "sent";
        }
        await tx.execute(sql`update staff_message set last_error_code = ${result.error} where id = ${id}`);
        return "failed";
      }
      if (row.status !== "sending") return "not_pending";
      if (result.ok) {
        await tx.execute(
          sql`update staff_message
                 set status = 'sent', sent_at = ${ts(at)}, cost_vnd = ${result.costVnd}, provider_message_id = ${result.providerMessageId}
               where id = ${id}`,
        );
        return "sent";
      }
      if (isPermanentEmailError(result.error)) {
        await setFailed(tx, id, result.error);
        return "failed";
      }
      const retryAt = attemptNo < MAX_DELIVERY_ATTEMPTS ? nextRetryAt(attemptNo, at) : null;
      if (retryAt) {
        await tx.execute(
          sql`update staff_message set status = 'queued', send_after = ${ts(retryAt)}, last_error_code = ${result.error} where id = ${id}`,
        );
        await deps.jobs.sendStaffDeliver(tx, payload, retryAt);
        return "retry_scheduled";
      }
      await setFailed(tx, id, result.error);
      return "failed";
    },
    deps.db,
  );
}

/**
 * Bounds a message whose checks, minting or rendering always throw: recorded as a delivery attempt
 * with `internal_error` on the retry schedule, `failed` after the last attempt. A missing minter
 * is a deployment bug a retry cannot fix: failed at once. Only a row still `queued` is touched;
 * null when nothing was recorded (the caller rethrows the original).
 */
async function recordUnexpectedError(
  payload: StaffMessagePayload,
  deps: StaffDeliverDeps,
  now: () => Date,
  final: boolean,
): Promise<"retry_scheduled" | "failed" | null> {
  const { tenantId, staffMessageId: id } = payload;
  return withSystemActor(
    tenantId,
    async (tx) => {
      const at = now();
      const row = await lockRow(tx, id);
      if (!row || row.status !== "queued") return null;
      const attemptNo = row.attempts + 1;
      const retryAt = !final && attemptNo < MAX_DELIVERY_ATTEMPTS ? nextRetryAt(attemptNo, at) : null;
      if (retryAt) {
        await tx.execute(
          sql`update staff_message
                 set status = 'queued', send_after = ${ts(retryAt)}, attempts = ${attemptNo},
                     last_attempt_at = ${ts(at)}, last_error_code = 'internal_error'
               where id = ${id}`,
        );
        await deps.jobs.sendStaffDeliver(tx, payload, retryAt);
        return "retry_scheduled";
      }
      await tx.execute(
        sql`update staff_message
               set status = 'failed', attempts = ${attemptNo}, last_attempt_at = ${ts(at)}, last_error_code = 'internal_error'
             where id = ${id}`,
      );
      return "failed";
    },
    deps.db,
  );
}
