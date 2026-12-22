// The message queue worker against the database (issue #80, ADR 0011 §1, §3, §3a, §4, §7).
// Runs as the APP role. Each case runs inside one outer transaction that is rolled back: the
// worker's own transactions (withSystemActor) become savepoints of it, so nothing is kept.
// Facts are set up the staff way (as the owner), then the worker runs as the system actor.
import { sql } from "drizzle-orm";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { MESSAGE_RELATED_TYPE_OF, type MessageType, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { createFakeQueueChannel, type QueueChannel, type QueueChannelResult } from "@/lib/messaging/queue/channels";
import { hashPortalLinkToken, redactPortalLinkTokens } from "@/lib/auth/portal/link-contract";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import { mintPortalLink, portalLinkTarget } from "@/lib/messaging/queue/portal-link";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import { appBossOptions, bossJobSender, type JobSender } from "@/lib/messaging/queue/jobs";
import { DELIVER_PAYLOAD_KEYS, DELIVER_QUEUE, PGBOSS_SCHEMA, type DeliverPayload } from "@/lib/messaging/queue/queues";
import { markSendUnknown, sweepTenant } from "@/lib/messaging/queue/sweep";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside, dropMessagesRefusedByRollback } from "./audit-rollback";
import { ROLLBACK_0055, UP_0055 } from "./rollback-0055";
import { UP_0057 } from "./rollback-0057";
import { UP_0059 } from "./rollback-0059";
import { UP_0060_ALONE } from "./rollback-0060";
import { UP_0061 } from "./rollback-0061";
import { UP_0063 } from "./rollback-0063";
import { UP_0064 } from "./rollback-0064";
import { REAPPLY_0068 } from "./rollback-0068";
import { keepClassSessionsAhead } from "./session-time";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const anonymous = (t: SeedTenant = A): RequestContext => ({ actorType: "anonymous", tenantId: t.id, userId: null, role: null, branchIds: [] });
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

class Rollback extends Error {}
/** Runs `fn` in one transaction that is always rolled back; `as(ctx)` switches the actor. */
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>, asOwner = false): Promise<T> {
  let result: T | undefined;
  try {
    await (asOwner ? owner.db : app.db).transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** A JobSender that records jobs instead of writing them. */
function recordingJobs(): JobSender & { sent: { payload: DeliverPayload; startAfter?: Date }[] } {
  const sent: { payload: DeliverPayload; startAfter?: Date }[] = [];
  return {
    sent,
    async sendDeliver(_tx, payload, startAfter) {
      sent.push({ payload, startAfter });
    },
  };
}

/** A channel whose answers are scripted, recording every text it was given. */
function scripted(route: "zalo" | "sms", answers: QueueChannelResult[]): QueueChannel & { texts: string[] } {
  const texts: string[] = [];
  return {
    name: "fake",
    route,
    texts,
    async send(m) {
      texts.push(m.text);
      return answers.shift() ?? { ok: true, providerMessageId: `fake-${route}-x`, costVnd: 0 };
    },
  };
}

// Outside quiet hours (10:00 in Asia/Ho_Chi_Minh), and later than any row's send_after.
const DAY = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
const MORNING = new Date(`${DAY}T03:00:00Z`);
// Inside quiet hours (22:00 local); they end at 07:00 local the next day (00:00 UTC).
const NIGHT = new Date(`${DAY}T15:00:00Z`);
const QUIET_END = new Date(new Date(`${DAY}T00:00:00Z`).getTime() + 86_400_000);

const ROOT = "example.test";

function deps(tx: Tx, over: Partial<DeliverDeps> & { at?: Date } = {}): DeliverDeps & { jobs: ReturnType<typeof recordingJobs> } {
  const at = over.at ?? MORNING;
  return {
    channels: over.channels ?? [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")],
    jobs: (over.jobs as ReturnType<typeof recordingJobs>) ?? recordingJobs(),
    now: () => at,
    rootDomain: over.rootDomain ?? (() => ROOT),
    generateToken: over.generateToken,
    onUnexpectedError: over.onUnexpectedError,
    db: tx as unknown as Db,
  };
}

type Pick = { related_id: string; student_id: string; branch_id: string; guardian_id: string };
/** As the owner: a record of `relatedType` of a student of its branch with a linked guardian who has a phone. */
async function pick(tx: Tx, relatedType: string, skip = 0, opts: { unmessaged?: boolean } = {}): Promise<Pick> {
  const roster = (cls: ReturnType<typeof sql>, startsAt: ReturnType<typeof sql>) =>
    sql`join tenant t on true
        join class_enrolment ce on ce.class_id = ${cls}
         and ce.joined_on <= (${startsAt} at time zone t.time_zone)::date
         and (ce.left_on is null or ce.left_on >= (${startsAt} at time zone t.time_zone)::date)
        join student_guardian sg on sg.student_id = ce.student_id
        join guardian g on g.id = sg.guardian_id and g.phone is not null
        join student s on s.id = ce.student_id and s.branch_id = cs.branch_id`;
  const q: Record<string, ReturnType<typeof sql>> = {
    enrolment: sql`select e.id as related_id, e.student_id, e.branch_id, sg.guardian_id
                   from enrolment e join student_guardian sg on sg.student_id = e.student_id
                   join guardian g on g.id = sg.guardian_id and g.phone is not null`,
    class_session: sql`select cs.id as related_id, ce.student_id, cs.branch_id, sg.guardian_id
                       from class_session cs ${roster(sql`cs.class_id`, sql`cs.starts_at`)}`,
  };
  // A record and guardian no message of any type names yet (the seed sends some absent notices).
  const unmessaged = opts.unmessaged
    ? sql`where not exists (select 1 from message m where m.related_id = ${sql.raw(relatedType === "enrolment" ? "e.id" : "cs.id")}
                              and m.guardian_id = sg.guardian_id)`
    : sql``;
  const [r] = await rows<Pick>(tx, sql`${q[relatedType]} ${unmessaged} order by 2, 1, 4 limit 1 offset ${skip}`);
  if (!r) throw new Error(`seed: no ${relatedType} with a linked student`);
  if (relatedType === "class_session") {
    // An absent notice is only due while the student is marked absent (0037, #98): mark them.
    await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
        select s.tenant_id, s.branch_id, s.id, s.class_id, ce.id, ce.student_id, 'absent'
          from class_session s join class_enrolment ce on ce.tenant_id = s.tenant_id and ce.class_id = s.class_id
         where s.id = ${r.related_id} and ce.student_id = ${r.student_id}
        on conflict (tenant_id, class_session_id, student_id) do update set status = 'absent', version = attendance.version + 1`);
  }
  return r;
}

const ids = { n: 0 };
const newId = () => `00000000-0000-4000-8080-${String(++ids.n).padStart(12, "0")}`;

/** As the system actor (a job): a message with a fixed id and its own occasion. */
async function insertMessage(
  tx: Tx,
  type: MessageType,
  p: Pick,
  kind: "guardian" | "student" = "guardian",
  t: SeedTenant = A,
  occasion = "test0080",
) {
  const id = newId();
  await setRequestContext(tx, system(t));
  await tx.execute(
    sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                             related_type, related_id, occasion)
        values (${id}, ${t.id}, ${p.branch_id}, ${type}, ${kind}, ${p.student_id},
                ${kind === "guardian" ? p.guardian_id : null}, ${MESSAGE_RELATED_TYPE_OF[type]}, ${p.related_id}, ${occasion})`,
  );
  return id;
}

/** As the owner: the student's latest `messages` consent decision. */
async function consent(tx: Tx, studentId: string, decision: "granted" | "withdrawn", t: SeedTenant = A) {
  await setRequestContext(tx, staff("owner", t));
  await tx.execute(
    sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, note)
        values (${t.id}, ${studentId}, 'messages', ${decision}, 'staff', 'test-80', ${userOf("owner", t).id},
                ${decision === "withdrawn" ? "Ghi chú mẫu (FAKE)" : null})`,
  );
}

type MessageRow = {
  status: string;
  channel: string | null;
  attempts: number;
  last_error_code: string | null;
  rendered_text: string | null;
  cost_vnd: string | null;
  provider_message_id: string | null;
  send_after: Date;
  template_id: string | null;
  default_template_id: string | null;
  recipient_kind: string;
  guardian_id: string | null;
  recipient_phone_masked: string | null;
};
async function readMessage(tx: Tx, id: string, t: SeedTenant = A): Promise<MessageRow> {
  await setRequestContext(tx, system(t));
  const [r] = await rows<MessageRow>(
    tx,
    sql`select status, channel, attempts, last_error_code, rendered_text, cost_vnd::text, provider_message_id,
               send_after, template_id, default_template_id, recipient_kind, guardian_id, recipient_phone_masked
          from message where id = ${id}`,
  );
  return r;
}

describe("delivery (#80 AC1, AC7)", () => {
  it("renders the built-in text with diacritics and records the fake channel's cost and provider id", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      const d = deps(tx);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, d);
      return { outcome, row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("sent");
    expect(r.row).toMatchObject({ status: "sent", channel: "fake", attempts: 1, cost_vnd: "0", last_error_code: null });
    expect(r.row.provider_message_id).toMatch(/^fake-zalo-/);
    // #131: the worker records the number of the call, masked (never the full phone).
    expect(r.row.recipient_phone_masked).toMatch(/^\*{7}\d{3}$/);
    // The built-in Zalo text (the seed overrides only the SMS text of this type).
    expect(r.row.default_template_id).not.toBeNull();
    expect(r.row.rendered_text).toMatch(/^Kính gửi Quý phụ huynh,\nTrung tâm xin thông báo học viên .+ vắng mặt tại buổi học lớp .+ lúc \d\d:\d\d ngày \d\d\/\d\d\/\d{4}\./);
    expect(r.row.rendered_text).toContain("Trân trọng,\nTrung tâm Mẫu A");
  });

  it("does nothing for a message that is no longer pending (a second job, the sweeper)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      const first = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx));
      const sms = scripted("sms", []);
      const second = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [sms] }));
      return { first, second, calls: sms.texts.length };
    });
    expect(r).toEqual({ first: "sent", second: "not_pending", calls: 0 });
  });
});

describe("enqueue (#80 AC1, AC6)", () => {
  it("files one message per related record, type and recipient, with one job in the caller's transaction", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      // A session and guardian the seed sent nothing about, so the first enqueue files the row.
      const p = await pick(tx, "class_session", 0, { unmessaged: true });
      const jobs = recordingJobs();
      const input = {
        type: "absent_notice" as const,
        branchId: p.branch_id,
        studentId: p.student_id,
        recipient: { kind: "guardian" as const, guardianId: p.guardian_id },
        relatedId: p.related_id,
      };
      await setRequestContext(tx, staff("owner"));
      const [{ before }] = await rows<{ before: number }>(
        tx,
        sql`select count(*)::int as before from message where related_id = ${p.related_id} and guardian_id = ${p.guardian_id}`,
      );
      // Attendance saved twice.
      expect(await enqueueMessage(tx, staff("owner"), input, jobs)).toBeNull();
      expect(await enqueueMessage(tx, staff("owner"), input, jobs)).toBeNull();
      const [{ n }] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from message where related_id = ${p.related_id} and message_type = 'absent_notice'
              and guardian_id = ${p.guardian_id} and occasion = ''`,
      );
      const [{ id }] = await rows<{ id: string }>(
        tx,
        sql`select id from message where related_id = ${p.related_id} and message_type = 'absent_notice'
              and guardian_id = ${p.guardian_id} and occasion = ''`,
      );
      // A job for an id that was never inserted (if any) finds nothing to do.
      const outcomes = [];
      for (const j of jobs.sent) {
        if (j.payload.messageId !== id) outcomes.push(await deliverMessage(j.payload, deps(tx)));
      }
      return { before, n, jobs: jobs.sent.map((j) => j.payload.messageId), id, outcomes };
    });
    expect(r.before).toBe(0);
    expect(r.n).toBe(1);
    // Only the insert that made the row sends a job, for that row; the repeat sends none.
    expect(r.jobs).toEqual([r.id]);
    expect(r.outcomes).toEqual([]);
  });

  it("a teacher files a student request; a system job may set an occasion and params and gets the id", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "enrolment");
      await setRequestContext(tx, system());
      const jobs = recordingJobs();
      const input = {
        type: "payment_reminder" as const,
        branchId: p.branch_id,
        studentId: p.student_id,
        recipient: { kind: "guardian" as const, guardianId: p.guardian_id },
        relatedId: p.related_id,
        occasion: "d7",
        params: { so_tien: "1.500.000 ₫" },
      };
      const first = await enqueueMessage(tx, system(), input, jobs);
      const again = await enqueueMessage(tx, system(), input, jobs);
      return { first, again, jobs: jobs.sent.map((j) => j.payload.messageId) };
    });
    expect(r.first).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.again).toBeNull();
    expect(r.jobs).toEqual([r.first]);
  });
});

describe("rules (#80 AC2–AC4)", () => {
  it("skips a message without recorded consent, and with consent withdrawn", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      // Make sure the latest decision is "withdrawn" (seed students may have none or a grant).
      await consent(tx, p.student_id, "withdrawn");
      const id = await insertMessage(tx, "absent_notice", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("skipped_no_consent");
    expect(r.row).toMatchObject({ status: "skipped_no_consent", attempts: 0, rendered_text: null });
  });

  it("sends the consent request while no decision is recorded (exempt)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      // A student with no messages decision at all (consent rows are append-only, so look for one).
      let p = await pick(tx, "class_session");
      for (let skip = 0; ; skip++) {
        p = await pick(tx, "class_session", skip);
        const [{ n }] = await rows<{ n: string }>(tx, sql`select count(*)::text as n from consent_record where student_id = ${p.student_id} and scope = 'messages'`);
        if (n === "0") break;
        if (skip > 200) throw new Error("seed: every rostered student has a messages decision");
      }
      const id = await insertMessage(tx, "consent_request", { ...p, related_id: p.student_id, branch_id: p.branch_id });
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("sent");
    // The Zalo text with {lien_ket} went (not the SMS fallback). Its recipient is not a portal
    // account here, so the link is the plain portal address, with no token.
    expect(r.row.channel).toBe("fake");
    expect(r.row.rendered_text).toContain(`https://${A.subdomain}.${ROOT}/portal`);
    expect(r.row.rendered_text).not.toContain("/l/");
  });

  it("skips the consent request after a messages withdrawal (ADR 0010 §5)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "withdrawn");
      const id = await insertMessage(tx, "consent_request", { ...p, related_id: p.student_id, branch_id: p.branch_id });
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("skipped_no_consent");
    expect(r.row).toMatchObject({ status: "skipped_no_consent", attempts: 0 });
  });

  it("holds a message inside quiet hours until they end, then sends it", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      const night = deps(tx, { at: NIGHT });
      const held = await deliverMessage({ tenantId: A.id, messageId: id }, night);
      const heldRow = await readMessage(tx, id);
      const early = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: new Date(QUIET_END.getTime() - 60_000) }));
      const later = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: QUIET_END }));
      return { held, heldRow, job: night.jobs.sent[0], early, later };
    });
    expect(r.held).toBe("held_quiet_hours");
    expect(r.heldRow).toMatchObject({ status: "held_quiet_hours", rendered_text: null, attempts: 0 });
    expect(new Date(r.heldRow.send_after).toISOString()).toBe(QUIET_END.toISOString());
    expect(r.job.startAfter?.toISOString()).toBe(QUIET_END.toISOString());
    expect(r.early).toBe("not_due");
    expect(r.later).toBe("sent");
  });

  it("waits for approval when the type's sending mode is staff approval", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await tx.execute(
        sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
            values (${A.id}, 'absent_notice', 'staff_approval', true, ${userOf("owner").id})
            on conflict (tenant_id, message_type) do update set sending_mode = 'staff_approval', enabled = true`,
      );
      const id = await insertMessage(tx, "absent_notice", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("waiting_approval");
    expect(r.row).toMatchObject({ status: "waiting_approval", attempts: 0 });
    // #130: it waits with the text the family would get and the template it came from (the approver reads it).
    expect(r.row.rendered_text).toContain("vắng mặt");
    expect(r.row.default_template_id).not.toBeNull();
  });

  it("skips a message whose type is switched off", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await tx.execute(
        sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
            values (${A.id}, 'absent_notice', 'automatic', false, ${userOf("owner").id})
            on conflict (tenant_id, message_type) do update set enabled = false`,
      );
      const id = await insertMessage(tx, "absent_notice", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("skipped_disabled");
    expect(r.row.status).toBe("skipped_disabled");
  });

  it("fails recipient_not_allowed when the student chose to receive messages themselves", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`update student set message_recipient = 'student' where id = ${p.student_id}`);
      const id = await insertMessage(tx, "absent_notice", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("failed");
    expect(r.row).toMatchObject({ status: "failed", last_error_code: "recipient_not_allowed", rendered_text: null });
  });
});

/** As the owner: the sending mode and switch of a type (a row, like the editor writes it). */
async function setMode(tx: Tx, type: MessageType, mode: "automatic" | "staff_approval", enabled = true) {
  await setRequestContext(tx, staff("owner"));
  await tx.execute(
    sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
        values (${A.id}, ${type}, ${mode}, ${enabled}, ${userOf("owner").id})
        on conflict (tenant_id, message_type) do update set sending_mode = ${mode}, enabled = ${enabled}`,
  );
}

describe("staff approval (#130, ADR 0011 §3i)", () => {
  it("an approved message is not held again, and the other rules still run (quiet hours)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await setMode(tx, "absent_notice", "staff_approval");
      const id = await insertMessage(tx, "absent_notice", p);
      const first = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx));
      await setRequestContext(tx, staff("owner"));
      await tx.execute(
        sql`update message set status = 'queued', send_after = greatest(send_after, now()), approval_decision = 'approved',
                   approval_decided_by = ${userOf("owner").id}, approval_decided_at = now() where id = ${id}`,
      );
      // Approved at night: not waiting again, but held for quiet hours like any message.
      const night = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: NIGHT }));
      const heldRow = await readMessage(tx, id);
      const later = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: QUIET_END }));
      return { first, night, heldRow, later, row: await readMessage(tx, id) };
    });
    expect(r.first).toBe("waiting_approval");
    expect(r.night).toBe("held_quiet_hours");
    expect(r.heldRow.status).toBe("held_quiet_hours");
    expect(r.later).toBe("sent");
    expect(r.row.status).toBe("sent");
  });

  it("a waiting message is never picked up again until decided", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await setMode(tx, "absent_notice", "staff_approval");
      const id = await insertMessage(tx, "absent_notice", p);
      await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx));
      return { again: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.again).toBe("not_pending");
    expect(r.row.status).toBe("waiting_approval");
  });

  it("a message that would fail or be skipped anyway does not wait (no consent, no address, no template values)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "withdrawn");
      await setMode(tx, "absent_notice", "staff_approval");
      const id = await insertMessage(tx, "absent_notice", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("skipped_no_consent");
  });

  it("no channel configured fails before the queue (channel check comes before approval)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await setMode(tx, "absent_notice", "staff_approval");
      const id = await insertMessage(tx, "absent_notice", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [] })), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("failed");
    expect(r.row).toMatchObject({ status: "failed", last_error_code: "channel_not_configured" });
  });

  it("a setting changed between filing and pickup does not apply to the filed message (AC3), in both directions", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      // Filed as automatic, then switched to approval: still goes out.
      await setMode(tx, "absent_notice", "automatic");
      const a = await insertMessage(tx, "absent_notice", p);
      await setMode(tx, "absent_notice", "staff_approval");
      const sent = await deliverMessage({ tenantId: A.id, messageId: a }, deps(tx));
      // Filed under approval, then switched to automatic: still waits.
      const b = await insertMessage(tx, "absent_notice", p, "guardian", A, "test0130b");
      await setMode(tx, "absent_notice", "automatic");
      const waits = await deliverMessage({ tenantId: A.id, messageId: b }, deps(tx));
      // Filed on, then switched off: still goes out; filed off, then switched on: still skipped.
      await setMode(tx, "absent_notice", "automatic", false);
      const c = await insertMessage(tx, "absent_notice", p, "guardian", A, "test0130c");
      await setMode(tx, "absent_notice", "automatic", true);
      const skipped = await deliverMessage({ tenantId: A.id, messageId: c }, deps(tx));
      return { sent, waits, skipped };
    });
    expect(r).toEqual({ sent: "sent", waits: "waiting_approval", skipped: "skipped_disabled" });
  });

  it("a fan-out guardian row keeps the mode and switch filed with its student request", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await setMode(tx, "absent_notice", "automatic");
      const id = await insertMessage(tx, "absent_notice", p, "student");
      await setMode(tx, "absent_notice", "staff_approval");
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx));
      await setRequestContext(tx, system());
      const copies = await rows<{ rule_sending_mode: string; rule_enabled: boolean; status: string }>(
        tx,
        sql`select rule_sending_mode, rule_enabled, status from message
             where student_id = ${p.student_id} and occasion = 'test0080' and recipient_kind = 'guardian'`,
      );
      return { outcome, copies };
    });
    expect(r.outcome).toBe("forwarded");
    expect(r.copies.length).toBeGreaterThan(0);
    for (const c of r.copies) expect(c).toMatchObject({ rule_sending_mode: "automatic", rule_enabled: true });
  });
});

describe("the related record and the values (ADR 0011 §3, §4)", () => {
  it("fails related_mismatch, rendering nothing, when the record is not the student's", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", { ...p, related_id: newId() });
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("failed");
    expect(r.row).toMatchObject({ status: "failed", last_error_code: "related_mismatch", rendered_text: null, attempts: 0 });
  });

  it("fails value_missing when a value the template needs is not available (payment reminder)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "enrolment");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "payment_reminder", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx)), row: await readMessage(tx, id) };
    });
    expect(r.outcome).toBe("failed");
    expect(r.row).toMatchObject({ status: "failed", last_error_code: "value_missing", rendered_text: null });
  });
});

describe("retries and fallback (#80 AC5)", () => {
  it("retries a channel failure after 1, 5 and 30 minutes, then fails with the error code", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      const fail: QueueChannelResult = { ok: false, error: "send_failed" };
      const zalo = scripted("zalo", [fail, fail, fail, fail]);
      const sms = scripted("sms", []);
      const steps: { outcome: string; status: string; attempts: number; next: string | null }[] = [];
      let at = MORNING;
      for (let i = 0; i < 4; i++) {
        const d = deps(tx, { at, channels: [zalo, sms] });
        const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, d);
        const row = await readMessage(tx, id);
        const next = d.jobs.sent[0]?.startAfter ?? null;
        steps.push({ outcome, status: row.status, attempts: row.attempts, next: next && `${(next.getTime() - at.getTime()) / 60_000}` });
        if (next) at = next;
      }
      return { steps, row: await readMessage(tx, id), smsCalls: sms.texts.length };
    });
    expect(r.steps).toEqual([
      { outcome: "retry_scheduled", status: "queued", attempts: 1, next: "1" },
      { outcome: "retry_scheduled", status: "queued", attempts: 2, next: "5" },
      { outcome: "retry_scheduled", status: "queued", attempts: 3, next: "30" },
      { outcome: "failed", status: "failed", attempts: 4, next: null },
    ]);
    expect(r.row.last_error_code).toBe("send_failed");
    // A failure that may pass is retried on Zalo, not handed to SMS.
    expect(r.smsCalls).toBe(0);
  });

  it("falls back to SMS once when Zalo refuses, in the same attempt; a retry stays on SMS", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      const zalo = scripted("zalo", [{ ok: false, error: "rejected" }]);
      const sms = scripted("sms", [{ ok: false, error: "send_failed" }, { ok: true, providerMessageId: "fake-sms-2", costVnd: 0 }]);
      const d1 = deps(tx, { channels: [zalo, sms] });
      const first = await deliverMessage({ tenantId: A.id, messageId: id }, d1);
      const afterFirst = await readMessage(tx, id);
      const second = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: d1.jobs.sent[0].startAfter, channels: [zalo, sms] }));
      return { first, afterFirst, second, row: await readMessage(tx, id), zaloCalls: zalo.texts.length, smsTexts: sms.texts };
    });
    expect(r.first).toBe("retry_scheduled");
    expect(r.afterFirst).toMatchObject({ status: "queued", attempts: 1, last_error_code: "send_failed" });
    expect(r.second).toBe("sent");
    expect(r.zaloCalls).toBe(1);
    expect(r.smsTexts).toHaveLength(2);
    // The center's own SMS text of the seed (an override) was used, with diacritics.
    expect(r.row).toMatchObject({ status: "sent", attempts: 2, provider_message_id: "fake-sms-2", cost_vnd: "0" });
    expect(r.row.template_id).not.toBeNull();
    expect(r.row.rendered_text).toMatch(/^Trung tâm mẫu thông báo: .+ vắng mặt buổi học ngày \d\d\/\d\d\/\d{4}\.$/);
  });

  it("fails at once on channel_auth_failed and send_unknown: no retry, no SMS; raises the alert for the first (#81, ADR 0020 §5)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const out: Record<string, unknown> = {};
      for (const error of ["channel_auth_failed", "send_unknown"] as const) {
        const id = await insertMessage(tx, "absent_notice", p, "guardian", A, `test0081${error}`);
        const zalo = scripted("zalo", [{ ok: false, error }]);
        const sms = scripted("sms", []);
        const alerts: unknown[] = [];
        const d = deps(tx, { channels: [zalo, sms] });
        const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, { ...d, onChannelAlert: (a) => alerts.push(a) });
        out[error] = { outcome, row: await readMessage(tx, id), smsCalls: sms.texts.length, retries: d.jobs.sent.length, alerts, audit: await auditOf(tx, [id]) };
      }
      // A balance alert rides on an ordinary permanent failure, which still falls back to SMS.
      const id = await insertMessage(tx, "absent_notice", p, "guardian", A, "test0081balance");
      const zalo = scripted("zalo", [{ ok: false, error: "rejected", alert: "channel_balance" }]);
      const sms = scripted("sms", [{ ok: true, providerMessageId: "fake-sms-9", costVnd: 0 }]);
      const alerts: unknown[] = [];
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, { ...deps(tx, { channels: [zalo, sms] }), onChannelAlert: (a) => alerts.push(a) });
      out.balance = { outcome, smsCalls: sms.texts.length, alerts };
      // The template of the center is not registered with Zalo: permanent, SMS once.
      const id2 = await insertMessage(tx, "absent_notice", p, "guardian", A, "test0081template");
      const z2 = scripted("zalo", [{ ok: false, error: "template_missing" }]);
      const s2 = scripted("sms", [{ ok: true, providerMessageId: "fake-sms-10", costVnd: 0 }]);
      out.templateMissing = { outcome: await deliverMessage({ tenantId: A.id, messageId: id2 }, deps(tx, { channels: [z2, s2] })), smsCalls: s2.texts.length };
      return out as Record<string, { outcome: string; row: { status: string; last_error_code: string; attempts: number }; smsCalls: number; retries: number; alerts: unknown[]; audit: { action: string; data: unknown }[] }>;
    });
    expect(r.channel_auth_failed).toMatchObject({ outcome: "failed", smsCalls: 0, retries: 0, alerts: [{ kind: "channel_auth_failed", tenantId: A.id }] });
    expect(r.channel_auth_failed.row).toMatchObject({ status: "failed", last_error_code: "channel_auth_failed", attempts: 1 });
    expect(r.send_unknown).toMatchObject({ outcome: "failed", smsCalls: 0, retries: 0, alerts: [] });
    expect(r.send_unknown.row).toMatchObject({ status: "failed", last_error_code: "send_unknown", attempts: 1 });
    // The worker's direct write leaves the same audit entry as the sweeper's.
    expect(r.send_unknown.audit).toEqual([expect.objectContaining({ action: "message.send_unknown", data: { channel: "fake", attempt: 1 } })]);
    expect(r.channel_auth_failed.audit.map((e) => e.action)).not.toContain("message.send_unknown");
    expect(r.balance).toMatchObject({ outcome: "sent", smsCalls: 1, alerts: [{ kind: "channel_balance", tenantId: A.id }] });
    expect(r.templateMissing).toMatchObject({ outcome: "sent", smsCalls: 1 });
  });

  it("hands the channel the template's placeholder values and no Zalo user id yet (#81 AC1)", async () => {
    const seen = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      const got: unknown[] = [];
      const spy: QueueChannel = {
        name: "fake",
        route: "zalo",
        async send(m) {
          got.push({ params: m.params, zaloUserId: m.zaloUserId });
          return { ok: true, providerMessageId: "fake-1", costVnd: 0 };
        },
      };
      await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [spy, scripted("sms", [])] }));
      return got as { params: Record<string, string>; zaloUserId: string | null }[];
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].zaloUserId).toBeNull();
    expect(Object.keys(seen[0].params).length).toBeGreaterThan(0);
    expect(seen[0].params.ten_hoc_vien).toBeTruthy();
  });

  it("fails channel_not_configured when no channel exists (production before Zalo/SMS)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      return { outcome: await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [] })), row: await readMessage(tx, id) };
    });
    expect(r.row).toMatchObject({ status: "failed", last_error_code: "channel_not_configured" });
  });
});

describe("an unexpected error in the checks or rendering (ADR 0011 §8)", () => {
  it("is recorded as an attempt with the retry schedule, then fails internal_error instead of looping (0045)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      // A consent request: its Zalo text has {lien_ket}, so the root domain is looked up.
      const studentId = A.records.portalAccount.studentIds[0];
      const [{ b }] = await rows<{ b: string }>(tx, sql`select branch_id as b from student where id = ${studentId}`);
      const p = { related_id: studentId, student_id: studentId, branch_id: b, guardian_id: A.records.portalAccount.guardianId };
      const id = await insertMessage(tx, "consent_request", p);
      // A bug in rendering: the root domain lookup throws every time.
      class RenderBugError extends Error {}
      const rootDomain = () => {
        throw new RenderBugError("boom");
      };
      const zalo = scripted("zalo", []);
      const errors: string[] = [];
      const steps: { outcome: string; status: string; attempts: number; code: string | null; next: string | null }[] = [];
      let at = MORNING;
      for (let i = 0; i < 4; i++) {
        const d = deps(tx, { at, channels: [zalo], rootDomain, onUnexpectedError: (n) => errors.push(n) });
        const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, d);
        const row = await readMessage(tx, id);
        const next = d.jobs.sent[0]?.startAfter ?? null;
        steps.push({ outcome, status: row.status, attempts: row.attempts, code: row.last_error_code, next: next && `${(next.getTime() - at.getTime()) / 60_000}` });
        if (next) at = next;
      }
      // A later job (the sweeper) finds a final row and does nothing.
      const after = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at, channels: [zalo], rootDomain }));
      return { steps, after, errors, calls: zalo.texts.length };
    });
    expect(r.steps).toEqual([
      { outcome: "retry_scheduled", status: "queued", attempts: 1, code: "internal_error", next: "1" },
      { outcome: "retry_scheduled", status: "queued", attempts: 2, code: "internal_error", next: "5" },
      { outcome: "retry_scheduled", status: "queued", attempts: 3, code: "internal_error", next: "30" },
      { outcome: "failed", status: "failed", attempts: 4, code: "internal_error", next: null },
    ]);
    expect(r.after).toBe("not_pending");
    expect(r.errors).toEqual(["RenderBugError", "RenderBugError", "RenderBugError", "RenderBugError"]);
    expect(r.calls).toBe(0);
  });
});

describe("signed portal links (#79 worker side, #230 item 3)", () => {
  const portal = A.records.portalAccount;
  const TOKEN = "T".repeat(43);
  const ORIGIN = `https://${A.subdomain}.${ROOT}`;
  /** A consent request (exempt from the consent check) to the seed portal account's guardian. */
  async function portalMessage(tx: Tx): Promise<string> {
    await setRequestContext(tx, staff("owner"));
    const studentId = portal.studentIds[0];
    const [{ b }] = await rows<{ b: string }>(tx, sql`select branch_id as b from student where id = ${studentId}`);
    return insertMessage(tx, "consent_request", { related_id: studentId, student_id: studentId, branch_id: b, guardian_id: portal.guardianId });
  }
  /** As the visitor of the center: what opening the link answers (a redeem; a used link stays used). */
  async function open(tx: Tx, token: string) {
    await setRequestContext(tx, { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] });
    const [r] = await rows<{ outcome: string; target_path: string | null }>(
      tx,
      sql`select outcome, target_path from app_portal_link_redeem(${hashPortalLinkToken(token)}, '198.51.100.79/32', 20, 15)`,
    );
    return r;
  }

  it("mints a link right before sending: the channel gets the token, the row and the link table do not", async () => {
    const r = await scenario(async (tx) => {
      const id = await portalMessage(tx);
      const zalo = scripted("zalo", []);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [zalo], generateToken: () => TOKEN }));
      const row = await readMessage(tx, id);
      return { outcome, row, texts: zalo.texts, opened: await open(tx, TOKEN) };
    });
    expect(r.outcome).toBe("sent");
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toContain(`${ORIGIN}/l/${TOKEN}`);
    expect(r.row.rendered_text).toContain(`${ORIGIN}/l/***`);
    expect(r.row.rendered_text).not.toContain(TOKEN);
    expect(r.row.rendered_text).toBe(redactPortalLinkTokens(r.texts[0]));
    // The link is real: it opens the consent page of the recipient's account.
    expect(r.opened).toEqual({ outcome: "signed_in", target_path: "/portal/consent" });
  });

  it("a quiet-hours hold mints nothing; the link is minted when the message is sent", async () => {
    const r = await scenario(async (tx) => {
      const id = await portalMessage(tx);
      const zalo = scripted("zalo", []);
      let minted = 0;
      const generateToken = () => {
        minted++;
        return TOKEN;
      };
      const held = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: NIGHT, channels: [zalo], generateToken }));
      const mintedWhileHeld = minted;
      const heldRow = await readMessage(tx, id);
      const heldOpen = await open(tx, TOKEN);
      const later = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: QUIET_END, channels: [zalo], generateToken }));
      return { held, mintedWhileHeld, heldRow, heldOpen, later, minted, texts: zalo.texts, opened: await open(tx, TOKEN) };
    });
    expect(r.held).toBe("held_quiet_hours");
    expect(r.mintedWhileHeld).toBe(0);
    expect(r.heldRow).toMatchObject({ status: "held_quiet_hours", rendered_text: null });
    expect(r.heldOpen.outcome).toBe("not_found");
    expect(r.later).toBe("sent");
    expect(r.minted).toBe(1);
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toContain(`/l/${TOKEN}`);
    expect(r.opened.outcome).toBe("signed_in");
  });

  it("a retry mints a new link and ends the earlier one", async () => {
    const r = await scenario(async (tx) => {
      const id = await portalMessage(tx);
      const zalo = scripted("zalo", [{ ok: false, error: "send_failed" }]);
      const first = "A".repeat(43);
      const second = "B".repeat(43);
      const d1 = deps(tx, { channels: [zalo], generateToken: () => first });
      const o1 = await deliverMessage({ tenantId: A.id, messageId: id }, d1);
      const o2 = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: d1.jobs.sent[0].startAfter, channels: [zalo], generateToken: () => second }));
      const row = await readMessage(tx, id);
      // The earlier link no longer signs anyone in; the new one does.
      const old = await open(tx, first);
      const current = await open(tx, second);
      return { o1, o2, row, texts: zalo.texts, old, current, first, second };
    });
    expect([r.o1, r.o2]).toEqual(["retry_scheduled", "sent"]);
    expect(r.texts[0]).toContain(`/l/${r.first}`);
    expect(r.texts[1]).toContain(`/l/${r.second}`);
    expect(r.row.rendered_text).not.toContain(r.first);
    expect(r.row.rendered_text).not.toContain(r.second);
    // Within one transaction (this scenario) the earlier link is marked used, not expired: the
    // production answer is checked in the next test.
    expect(r.old.outcome).toBe("used");
    expect(r.current.outcome).toBe("signed_in");
  });

  it("the earlier link of a retried message answers expired (ADR 0010 §4)", async () => {
    const r = await scenario(async (tx) => {
      const id = await portalMessage(tx);
      const zalo = scripted("zalo", [{ ok: false, error: "send_failed" }]);
      const first = "A".repeat(43);
      const second = "B".repeat(43);
      const d1 = deps(tx, { channels: [zalo], generateToken: () => first });
      await deliverMessage({ tenantId: A.id, messageId: id }, d1);
      // Production mints the retry's link in a later transaction: make the first link older than
      // this transaction's clock, as the owner connection (the app role cannot update links).
      await setRequestContext(tx, system());
      await tx.execute(sql`alter table portal_link_token disable trigger portal_link_token_guard`);
      await tx.execute(sql`update portal_link_token set created_at = created_at - interval '1 hour' where message_id = ${id}`);
      await tx.execute(sql`alter table portal_link_token enable trigger portal_link_token_guard`);
      await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { at: d1.jobs.sent[0].startAfter, channels: [zalo], generateToken: () => second }));
      return { old: await open(tx, first), current: await open(tx, second) };
    }, true);
    expect(r.old.outcome).toBe("expired");
    expect(r.current.outcome).toBe("signed_in");
  });

  it("without an eligible account the link is the plain portal address and nothing is minted", async () => {
    const r = await scenario(async (tx) => {
      const id = await portalMessage(tx);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${portal.id}`);
      const zalo = scripted("zalo", []);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [zalo], generateToken: () => TOKEN }));
      return { outcome, row: await readMessage(tx, id), texts: zalo.texts, opened: await open(tx, TOKEN) };
    });
    expect(r.outcome).toBe("sent");
    expect(r.texts[0]).toContain(`${ORIGIN}/portal`);
    expect(r.texts[0]).not.toContain("/l/");
    expect(r.row.rendered_text).toBe(r.texts[0]);
    expect(r.opened.outcome).toBe("not_found");
  });

  it("a center without a subdomain sends the SMS text (no portal address), and mints nothing", async () => {
    const r = await scenario(async (tx) => {
      // The app role cannot touch tenant_domain (0002) and iem_owner cannot switch to iem_app
      // (tenancy.test.ts), so the whole scenario runs on the owner connection.
      const id = await portalMessage(tx);
      await tx.execute(sql`delete from tenant_domain where tenant_id = ${A.id}`);
      const zalo = scripted("zalo", []);
      const sms = scripted("sms", []);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [zalo, sms], generateToken: () => TOKEN }));
      return { outcome, row: await readMessage(tx, id), zalo: zalo.texts, sms: sms.texts, opened: await open(tx, TOKEN) };
    }, true);
    expect(r.outcome).toBe("sent");
    expect(r.zalo).toHaveLength(0);
    expect(r.sms).toHaveLength(1);
    expect(r.row.rendered_text).not.toContain("{lien_ket}");
    expect(r.row.rendered_text).not.toContain("/l/");
    expect(r.opened.outcome).toBe("not_found");
  });

  it("a failed render of the signed text mints nothing (the length is checked with a placeholder link first)", async () => {
    // An origin whose plain portal address fits the 200-character limit of {lien_ket} but whose
    // signed link (/l/ + 43 characters) does not.
    const root = `${"a".repeat(170 - (ORIGIN.length - ROOT.length) - 5)}.test`;
    const r = await scenario(async (tx) => {
      const id = await portalMessage(tx);
      const zalo = scripted("zalo", []);
      let minted = 0;
      const generateToken = () => {
        minted++;
        return TOKEN;
      };
      const outcome = await deliverMessage(
        { tenantId: A.id, messageId: id },
        deps(tx, { channels: [zalo], rootDomain: () => root, generateToken }),
      );
      return { outcome, row: await readMessage(tx, id), minted, opened: await open(tx, TOKEN), texts: zalo.texts };
    });
    expect(r.outcome).toBe("failed");
    expect(r.row).toMatchObject({ status: "failed", last_error_code: "value_missing" });
    expect(r.minted).toBe(0);
    expect(r.opened.outcome).toBe("not_found");
    expect(r.texts).toHaveLength(0);
  });

  it("a permanent Zalo failure after minting falls back to SMS: no link in the SMS text or the stored text", async () => {
    const r = await scenario(async (tx) => {
      const id = await portalMessage(tx);
      const zalo = scripted("zalo", [{ ok: false, error: "rejected" }]);
      const sms = scripted("sms", []);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [zalo, sms], generateToken: () => TOKEN }));
      const row = await readMessage(tx, id);
      const [t] = await rows<{ channel: string }>(
        tx,
        sql`select channel from message_template where id = ${row.template_id ?? row.default_template_id}
            union all select channel from message_template_default where id = ${row.template_id ?? row.default_template_id}`,
      );
      return { outcome, row, zalo: zalo.texts, sms: sms.texts, smsTemplate: t?.channel };
    });
    expect(r.outcome).toBe("sent");
    expect(r.zalo).toHaveLength(1);
    expect(r.zalo[0]).toContain(`/l/${TOKEN}`);
    expect(r.sms).toHaveLength(1);
    expect(r.sms[0]).not.toContain("/l/");
    expect(r.sms[0]).not.toContain(TOKEN);
    expect(r.row).toMatchObject({ status: "sent" });
    // The stored text and template are the SMS ones, not the Zalo text that carried the link.
    expect(r.smsTemplate).toBe("sms");
    expect(r.row.rendered_text).toBe(r.sms[0]);
    expect(r.row.rendered_text).not.toContain("/l/");
  });

  /** As the owner: a session of a class of the portal student's branch, with the student placed in that class. */
  async function placedSession(tx: Tx, withReport: boolean) {
    await setRequestContext(tx, staff("owner"));
    const studentId = portal.studentIds[0];
    const [cs] = await rows<{ id: string; class_id: string; branch_id: string; course_id: string; start: string; report_id: string | null }>(
      tx,
      sql`select cs.id, cs.class_id, cs.branch_id, c.course_id, cs.starts_at::date::text as start, lr.id as report_id
            from class_session cs join class c on c.id = cs.class_id
            join student s on s.branch_id = cs.branch_id and s.id = ${studentId}
            ${withReport ? sql`join` : sql`left join`} lesson_report lr on lr.class_session_id = cs.id
           order by cs.starts_at limit 1`,
    );
    const [en] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${cs.branch_id}, ${studentId}, ${cs.course_id}, ${cs.start}::date) returning id`,
    );
    await tx.execute(
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${A.id}, ${cs.branch_id}, ${cs.class_id}, ${en.id}, ${studentId}, ${cs.start}::date)`,
    );
    return { studentId, session: cs };
  }

  it("a lesson_report_ready link opens that lesson (/portal/learning/<session>?child=<student>)", async () => {
    const r = await scenario(async (tx) => {
      const { studentId, session: cs } = await placedSession(tx, true);
      await consent(tx, studentId, "granted");
      const id = await insertMessage(tx, "lesson_report_ready", { related_id: cs.report_id!, student_id: studentId, branch_id: cs.branch_id, guardian_id: portal.guardianId });
      const zalo = scripted("zalo", []);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, { channels: [zalo], generateToken: () => TOKEN }));
      return { outcome, row: await readMessage(tx, id), texts: zalo.texts, opened: await open(tx, TOKEN), sessionId: cs.id, studentId };
    });
    expect(r.row.last_error_code).toBeNull();
    expect(r.outcome).toBe("sent");
    expect(r.texts[0]).toContain(`/l/${TOKEN}`);
    expect(r.opened).toEqual({ outcome: "signed_in", target_path: `/portal/learning/${r.sessionId}?child=${r.studentId}` });
  });

  it("a schedule_change link opens the timetable (/portal/schedule)", async () => {
    // The built-in text cannot render every change kind yet (#139's template), so the link is
    // minted the way the worker does, for a real schedule_change message, and opened. Since 0133
    // the message is about a schedule_notice: a session of the child's class is moved and logged,
    // and the notice job gathers it (app_schedule_notice_collect, as if the window had closed).
    const r = await scenario(async (tx) => {
      const { studentId, session: cs } = await placedSession(tx, false);
      await keepClassSessionsAhead(tx, cs.class_id, 1); // the seed's sessions run out as the calendar moves on
      const [next] = await rows<{ id: string }>(
        tx,
        sql`select id from class_session where class_id = ${cs.class_id} and status = 'scheduled'
             and starts_at > now() + interval '1 day' order by starts_at limit 1`,
      );
      await tx.execute(sql`update class_session set status = 'moved', starts_at = starts_at + interval '2 hours',
                             ends_at = ends_at + interval '2 hours', version = version + 1 where id = ${next.id}`);
      await tx.execute(
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at,
                                         previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id)
            select tenant_id, branch_id, class_id, id, 'moved', starts_at - interval '2 hours', ends_at - interval '2 hours',
                   room_id, teacher_id, starts_at, ends_at, room_id, teacher_id
              from class_session where id = ${next.id}`,
      );
      await setRequestContext(tx, system());
      const [notice] = await rows<{ notice_id: string }>(
        tx,
        sql`select notice_id from app_schedule_notice_collect(now() + interval '11 minutes') where student_id = ${studentId}`,
      );
      const id = await insertMessage(tx, "schedule_change", { related_id: notice.notice_id, student_id: studentId, branch_id: cs.branch_id, guardian_id: portal.guardianId });
      await setRequestContext(tx, system());
      const url = await mintPortalLink(tx, id, portalLinkTarget("schedule_change"), ORIGIN, () => TOKEN);
      return { url, opened: await open(tx, TOKEN) };
    });
    expect(r.url).toBe(`${ORIGIN}/l/${TOKEN}`);
    expect(r.opened).toEqual({ outcome: "signed_in", target_path: "/portal/schedule" });
  });

  it("does not read the portal address when no text of the send uses {lien_ket}", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const id = await insertMessage(tx, "absent_notice", p);
      const zalo = scripted("zalo", []);
      let rootReads = 0;
      const outcome = await deliverMessage(
        { tenantId: A.id, messageId: id },
        deps(tx, {
          channels: [zalo],
          rootDomain: () => {
            rootReads++;
            return ROOT;
          },
        }),
      );
      return { outcome, rootReads };
    });
    expect(r.outcome).toBe("sent");
    expect(r.rootReads).toBe(0);
  });
});

describe("fan-out of a student request to the guardians (ADR 0011 §3a)", () => {
  it("creates one guardian message per linked guardian, marks the request forwarded, and delivers each", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await setRequestContext(tx, staff("owner"));
      const links = await rows<{ guardian_id: string }>(
        tx,
        sql`select guardian_id from student_guardian where student_id = ${p.student_id} order by guardian_id`,
      );
      const id = await insertMessage(tx, "absent_notice", p, "student");
      const d = deps(tx);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: id }, d);
      const request = await readMessage(tx, id);
      await setRequestContext(tx, system());
      const children = await rows<{ id: string; guardian_id: string; status: string; occasion: string }>(
        tx,
        sql`select id, guardian_id, status, occasion from message
             where related_id = ${p.related_id} and student_id = ${p.student_id} and message_type = 'absent_notice'
               and recipient_kind = 'guardian' and occasion = 'test0080' order by guardian_id`,
      );
      // A retried job fans out again: nothing new.
      const again = await deliverMessage({ tenantId: A.id, messageId: id }, deps(tx));
      const delivered = [];
      for (const j of d.jobs.sent) delivered.push(await deliverMessage(j.payload, deps(tx)));
      return { outcome, request, links, children, jobs: d.jobs.sent.map((j) => j.payload.messageId), again, delivered };
    });
    expect(r.outcome).toBe("forwarded");
    expect(r.request).toMatchObject({ status: "forwarded", attempts: 0, rendered_text: null, channel: null });
    expect(r.children.map((c) => c.guardian_id)).toEqual(r.links.map((l) => l.guardian_id));
    expect(r.children.every((c) => c.status === "queued")).toBe(true);
    expect(r.jobs.sort()).toEqual(r.children.map((c) => c.id).sort());
    expect(r.again).toBe("not_pending");
    expect(r.delivered.every((o) => o === "sent")).toBe(true);
  });
});

describe("tenant isolation of the worker (#80 AC8)", () => {
  it("a job for tenant X cannot read or change a message of tenant Y", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const idA = await insertMessage(tx, "absent_notice", p);
      await setRequestContext(tx, staff("owner", B));
      const pB = await pick(tx, "class_session");
      await consent(tx, pB.student_id, "granted", B);
      const idB = await insertMessage(tx, "absent_notice", pB, "guardian", B);
      const zalo = scripted("zalo", []);
      const crossAB = await deliverMessage({ tenantId: B.id, messageId: idA }, deps(tx, { channels: [zalo] }));
      const crossBA = await deliverMessage({ tenantId: A.id, messageId: idB }, deps(tx, { channels: [zalo] }));
      // Tenant A's system context sees none of B's rows at all.
      await setRequestContext(tx, system(A));
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from message where tenant_id = ${B.id}`);
      const values = await rows(tx, sql`select * from app_message_render_values(${idB})`);
      const fanout = await rows(tx, sql`select * from app_message_family_guardians(${idB})`);
      return { crossAB, crossBA, a: await readMessage(tx, idA), b: await readMessage(tx, idB, B), calls: zalo.texts.length, n, values, fanout };
    });
    expect(r.crossAB).toBe("not_found");
    expect(r.crossBA).toBe("not_found");
    expect(r.a.status).toBe("queued");
    expect(r.b.status).toBe("queued");
    expect(r.calls).toBe(0);
    expect(r.n).toBe(0);
    expect(r.values).toEqual([]);
    expect(r.fanout).toEqual([]);
  });
});

describe("the sweeper (ADR 0011 §1)", () => {
  it("re-sends jobs for due queued or held messages of one tenant only, never for sending or future ones", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      const due = await insertMessage(tx, "absent_notice", p);
      const later = await insertMessage(tx, "makeup_reminder", p);
      await tx.execute(sql`update message set send_after = ${new Date(MORNING.getTime() + 3600_000).toISOString()}::timestamptz where id = ${later}`);
      const sending = await insertMessage(tx, "schedule_change", p);
      await tx.execute(sql`update message set status = 'sending', last_attempt_at = ${MORNING.toISOString()}::timestamptz where id = ${sending}`);
      const jobs = recordingJobs();
      await sweepTenant(A.id, { jobs, now: () => MORNING, db: tx as unknown as Db });
      const swept = jobs.sent.map((j) => j.payload);
      return { due, later, sending, swept };
    });
    const ids = r.swept.map((s) => s.messageId);
    expect(ids).toContain(r.due);
    expect(ids).not.toContain(r.later);
    expect(ids).not.toContain(r.sending);
    expect(r.swept.every((s) => s.tenantId === A.id)).toBe(true);
  });
});

describe("pg-boss as the app role (ADR 0011 §7)", () => {
  let owner: postgres.Sql;
  beforeAll(() => {
    owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await owner?.end({ timeout: 5 });
  });

  it("the app role uses the pgboss schema without any DDL right", async () => {
    const [p] = await rows<{ create: boolean; usage: boolean; owner: string }>(
      app.db,
      sql`select has_schema_privilege('iem_app', ${PGBOSS_SCHEMA}, 'CREATE') as create,
                 has_schema_privilege('iem_app', ${PGBOSS_SCHEMA}, 'USAGE') as usage,
                 (select nspowner::regrole::text from pg_namespace where nspname = ${PGBOSS_SCHEMA}) as owner`,
    );
    expect(p).toEqual({ create: false, usage: true, owner: "iem_owner" });
    const err = await app.db.execute(sql.raw(`create table ${PGBOSS_SCHEMA}.not_allowed (id int)`)).catch((e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code);
    expect(err).toBe("42501");
    // Every table: DML for the app role; none owned by it.
    const tables = await owner<{ t: string; ok: boolean }[]>`
      select c.relname as t,
             has_table_privilege('iem_app', c.oid, 'select, insert, update, delete') as ok
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = ${PGBOSS_SCHEMA} and c.relkind in ('r', 'p')`;
    expect(tables.length).toBeGreaterThan(3);
    expect(tables.filter((t) => !t.ok)).toEqual([]);
    const defaults = await owner<{ n: number }[]>`
      select count(*)::int as n from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
       where n.nspname = ${PGBOSS_SCHEMA} and d.defaclrole = 'iem_owner'::regrole`;
    expect(defaults[0].n).toBe(3);
  });

  it("starts with migration off, sends a job inside the enqueue transaction, and fetches and completes it", async () => {
    const boss = new PgBoss({ ...appBossOptions(process.env.DATABASE_URL!), supervise: false, schedule: false, registerInstance: false, max: 2 });
    await boss.start();
    try {
      const sender = bossJobSender(() => boss);
      let messageId = "";
      // Rolled back: neither the message nor its job remains.
      await scenario(async (tx) => {
        await setRequestContext(tx, staff("owner"));
        const p = await pick(tx, "class_session");
        await setRequestContext(tx, system());
        messageId =
          (await enqueueMessage(
            tx,
            system(),
            {
              type: "absent_notice",
              branchId: p.branch_id,
              studentId: p.student_id,
              recipient: { kind: "guardian", guardianId: p.guardian_id },
              relatedId: p.related_id,
              occasion: "test0080",
            },
            sender,
          )) ?? "";
        const inTx = await rows<{ data: Record<string, unknown> }>(
          tx,
          sql`select data from pgboss.job where name = ${DELIVER_QUEUE} and singleton_key = ${messageId}`,
        );
        expect(inTx.map((j) => Object.keys(j.data).sort())).toEqual([[...DELIVER_PAYLOAD_KEYS].sort()]);
      });
      expect(messageId).not.toBe("");
      const [{ n }] = await rows<{ n: number }>(app.db, sql`select count(*)::int as n from pgboss.job where singleton_key = ${messageId}`);
      expect(n).toBe(0);

      // Committed path: send, fetch and complete as the app role (a payload only, no message row).
      const jobId = await boss.send(DELIVER_QUEUE, { tenantId: A.id, messageId: newId() }, { singletonKey: newId() });
      expect(jobId).toBeTruthy();
      const [found] = await boss.findJobs(DELIVER_QUEUE, { id: jobId! });
      expect(found?.state).toBe("created");
      expect((await boss.complete(DELIVER_QUEUE, jobId!, null, { includeQueued: true })).affected).toBe(1);
      await boss.deleteJob(DELIVER_QUEUE, jobId!);
    } finally {
      await boss.stop({ graceful: false, timeout: 5000 });
    }
  });

  it("every stored delivery job carries { tenantId, messageId } and nothing else", async () => {
    const jobs = await rows<{ keys: string[] }>(
      app.db,
      sql`select array(select jsonb_object_keys(data) order by 1) as keys from pgboss.job where name = ${DELIVER_QUEUE}`,
    );
    for (const j of jobs) expect(j.keys).toEqual([...DELIVER_PAYLOAD_KEYS].sort());
  });
});

// ===== #230 items 1, 3, 4 (migration 0045, ADR 0011 §3, §8a) =====================================

/** Run `q` in a savepoint and return its SQLSTATE (undefined when it succeeded). */
async function sqlState(tx: Tx, q: ReturnType<typeof sql>): Promise<string | undefined> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

/** As the owner: an integer tenant setting. */
async function setting(tx: Tx, key: string, value: number) {
  await setRequestContext(tx, staff("owner"));
  await tx.execute(
    sql`insert into tenant_setting (tenant_id, key, value, updated_by)
        values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb, ${userOf("owner").id})
        on conflict (tenant_id, key) do update set value = excluded.value`,
  );
}

type AuditRow = { action: string; entity_type: string; entity_id: string; branch_id: string | null; actor_type: string; data: unknown };
/** As the owner: the audit entries about these messages. */
async function auditOf(tx: Tx, ids: string[]): Promise<AuditRow[]> {
  await setRequestContext(tx, staff("owner"));
  return rows<AuditRow>(
    tx,
    sql`select action, entity_type, entity_id, branch_id, actor_type, data from audit_log
         where entity_type = 'message' and entity_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
         order by id`,
  );
}

const minutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

describe("rows stuck in sending (#230 item 1, ADR 0011 §8a)", () => {
  /** As the system actor: the row as the worker leaves it during a channel call that started at `at`. */
  async function sendingSince(tx: Tx, id: string, at: Date) {
    await setRequestContext(tx, system());
    await tx.execute(
      sql`update message set status = 'sending', channel = 'fake', attempts = 1, last_attempt_at = ${at.toISOString()}::timestamptz
           where id = ${id}`,
    );
  }

  it("marks rows sending longer than the setting failed / send_unknown with an audit entry, never re-sends them", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      const stuck = await insertMessage(tx, "absent_notice", p, "guardian", A, "stuck1");
      const young = await insertMessage(tx, "absent_notice", p, "guardian", A, "stuck2");
      await sendingSince(tx, stuck, minutes(MORNING, -11));
      await sendingSince(tx, young, minutes(MORNING, -9));
      const marked = await markSendUnknown(A.id, { now: () => MORNING, db: tx as unknown as Db });
      // Neither the sweeper nor a later job sends it again.
      const jobs = recordingJobs();
      await sweepTenant(A.id, { jobs, now: () => MORNING, db: tx as unknown as Db });
      const again = await deliverMessage({ tenantId: A.id, messageId: stuck }, deps(tx));
      return {
        marked,
        stuck: await readMessage(tx, stuck),
        young: await readMessage(tx, young),
        swept: jobs.sent.map((j) => j.payload.messageId),
        again,
        audit: await auditOf(tx, [stuck, young]),
        stuckId: stuck,
        branch: p.branch_id,
      };
    });
    expect(r.marked).toBe(1);
    expect(r.stuck).toMatchObject({ status: "failed", last_error_code: "send_unknown", attempts: 1, channel: "fake" });
    expect(r.young).toMatchObject({ status: "sending", last_error_code: null });
    expect(r.swept).not.toContain(r.stuckId);
    expect(r.again).toBe("not_pending");
    expect(r.audit).toEqual([
      {
        action: "message.send_unknown",
        entity_type: "message",
        entity_id: r.stuckId,
        branch_id: r.branch,
        actor_type: "system",
        data: { channel: "fake", attempt: 1 },
      },
    ]);
  });

  it("follows the tenant setting messaging.send_unknown_after_minutes", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      const id = await insertMessage(tx, "absent_notice", p, "guardian", A, "stuck3");
      await sendingSince(tx, id, minutes(MORNING, -20));
      await setting(tx, "messaging.send_unknown_after_minutes", 30);
      const at30 = await markSendUnknown(A.id, { now: () => MORNING, db: tx as unknown as Db });
      const at31 = await markSendUnknown(A.id, { now: () => minutes(MORNING, 11), db: tx as unknown as Db });
      // Out of range (5 to 1440): refused loudly, not silently replaced by the default.
      await setting(tx, "messaging.send_unknown_after_minutes", 1);
      const bad = await markSendUnknown(A.id, { now: () => MORNING, db: tx as unknown as Db }).then(
        () => "ok",
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
      return { at30, at31, bad };
    });
    expect(r).toEqual({ at30: 0, at31: 1, bad: "22023" });
  });

  it("records and audits the late outcome of the call it gave up on: sent, or the channel's error; no fallback, no retry", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      const ok = await insertMessage(tx, "absent_notice", p, "guardian", A, "late1");
      const bad = await insertMessage(tx, "absent_notice", p, "guardian", A, "late2");
      const transient = await insertMessage(tx, "absent_notice", p, "guardian", A, "late3");
      const marked: number[] = [];
      /** A Zalo call that lasts 11 minutes: the sweeper runs while it is under way. */
      const slow = (answer: QueueChannelResult): QueueChannel => ({
        name: "fake",
        route: "zalo",
        async send() {
          marked.push(await markSendUnknown(A.id, { now: () => minutes(MORNING, 11), db: tx as unknown as Db }));
          return answer;
        },
      });
      const sms = scripted("sms", []);
      const okOutcome = await deliverMessage(
        { tenantId: A.id, messageId: ok },
        deps(tx, { channels: [slow({ ok: true, providerMessageId: "fake-zalo-late", costVnd: 0 }), sms] }),
      );
      const d = deps(tx, { channels: [slow({ ok: false, error: "rejected" }), sms] });
      const badOutcome = await deliverMessage({ tenantId: A.id, messageId: bad }, d);
      // A late transient failure is final too: no retry job, no SMS (defaults row 106).
      const t = deps(tx, { channels: [slow({ ok: false, error: "send_failed" }), sms] });
      const transientOutcome = await deliverMessage({ tenantId: A.id, messageId: transient }, t);
      return {
        marked,
        okOutcome,
        badOutcome,
        transientOutcome,
        ok: await readMessage(tx, ok),
        bad: await readMessage(tx, bad),
        transient: await readMessage(tx, transient),
        smsCalls: sms.texts.length,
        retries: d.jobs.sent.length + t.jobs.sent.length,
        audit: await auditOf(tx, [ok, bad, transient]),
        ids: { ok, bad, transient },
        branch: p.branch_id,
      };
    });
    expect(r.marked).toEqual([1, 1, 1]);
    expect(r.okOutcome).toBe("sent");
    // The code stays send_unknown on a late success: the trace that the outcome came late.
    expect(r.ok).toMatchObject({ status: "sent", provider_message_id: "fake-zalo-late", cost_vnd: "0", last_error_code: "send_unknown", attempts: 1 });
    expect(r.badOutcome).toBe("failed");
    expect(r.bad).toMatchObject({ status: "failed", last_error_code: "rejected", attempts: 1, provider_message_id: null });
    expect(r.transientOutcome).toBe("failed");
    expect(r.transient).toMatchObject({ status: "failed", last_error_code: "send_failed", attempts: 1, provider_message_id: null });
    expect(r.smsCalls).toBe(0);
    expect(r.retries).toBe(0);
    // Each message: the sweeper's "unknown", then the resolution (codes only, no phone or text).
    const entry = (id: string, action: string, data: unknown) => ({
      action,
      entity_type: "message",
      entity_id: id,
      branch_id: r.branch,
      actor_type: "system",
      data,
    });
    const unknown = { channel: "fake", attempt: 1 };
    expect(r.audit).toEqual([
      entry(r.ids.ok, "message.send_unknown", unknown),
      entry(r.ids.ok, "message.send_resolved", { ...unknown, outcome: "sent" }),
      entry(r.ids.bad, "message.send_unknown", unknown),
      entry(r.ids.bad, "message.send_resolved", { ...unknown, outcome: "rejected" }),
      entry(r.ids.transient, "message.send_unknown", unknown),
      entry(r.ids.transient, "message.send_resolved", { ...unknown, outcome: "send_failed" }),
    ]);
  });

  it("message_guard: a send_unknown row changes only to its call's outcome; other final rows never (as iem_app)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      const unknown = await insertMessage(tx, "absent_notice", p, "guardian", A, "guard1");
      const failed = await insertMessage(tx, "absent_notice", p, "guardian", A, "guard2");
      const plain = await insertMessage(tx, "absent_notice", p, "guardian", A, "guard3");
      await setRequestContext(tx, system());
      await tx.execute(
        sql`update message set status = 'sending', channel = 'fake', attempts = 1, rendered_text = 'x',
                   last_attempt_at = ${MORNING.toISOString()}::timestamptz where id in (${unknown}, ${failed})`,
      );
      await tx.execute(sql`update message set status = 'failed', last_error_code = 'send_unknown' where id = ${unknown}`);
      await tx.execute(sql`update message set status = 'failed', last_error_code = 'send_failed' where id = ${failed}`);
      const sentSql = (id: string) =>
        sql`update message set status = 'sent', sent_at = now(), cost_vnd = 0, provider_message_id = 'p' where id = ${id}`;
      return {
        // A row without a call under way is not `sending`.
        sendingWithoutAttempt: await sqlState(tx, sql`update message set status = 'sending' where id = ${plain}`),
        // Back to the queue (a resend), another text, another attempt number, a non-channel code.
        requeue: await sqlState(tx, sql`update message set status = 'queued' where id = ${unknown}`),
        newText: await sqlState(tx, sql`update message set status = 'sent', sent_at = now(), cost_vnd = 0, rendered_text = 'y' where id = ${unknown}`),
        newAttempt: await sqlState(tx, sql`update message set status = 'sent', sent_at = now(), cost_vnd = 0, attempts = 2 where id = ${unknown}`),
        otherCode: await sqlState(tx, sql`update message set last_error_code = 'internal_error' where id = ${unknown}`),
        // An ordinary failed row stays failed.
        failedToSent: await sqlState(tx, sentSql(failed)),
        // The one admitted change, once.
        late: await sqlState(tx, sentSql(unknown)),
        afterLate: await sqlState(tx, sql`update message set cost_vnd = 5 where id = ${unknown}`),
      };
    });
    expect(r).toEqual({
      sendingWithoutAttempt: "23514",
      requeue: "23514",
      newText: "23514",
      newAttempt: "23514",
      otherCode: "23514",
      failedToSent: "23514",
      late: undefined,
      afterLate: "23514",
    });
  });
});

describe("per-recipient rate check (#230 item 4, ADR 0011 §3)", () => {
  it("fails rate_limited once the phone had the cap within the window, audits it, and sends nothing", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "granted");
      await setting(tx, "messaging.max_per_recipient", 2);
      const ids: string[] = [];
      for (const o of ["rate1", "rate2", "rate3", "rate4"]) ids.push(await insertMessage(tx, "absent_notice", p, "guardian", A, o));
      const zalo = scripted("zalo", []);
      const outcomes = [];
      // Three within the window; the fourth 25 hours later, when the first two have left it.
      for (const [i, at] of [MORNING, minutes(MORNING, 1), minutes(MORNING, 2), minutes(MORNING, 25 * 60)].entries()) {
        outcomes.push(await deliverMessage({ tenantId: A.id, messageId: ids[i] }, deps(tx, { at, channels: [zalo] })));
      }
      const limited = await readMessage(tx, ids[2]);
      return { outcomes, limited, calls: zalo.texts.length, audit: await auditOf(tx, ids), limitedId: ids[2], branch: p.branch_id };
    });
    expect(r.outcomes).toEqual(["sent", "sent", "failed", "sent"]);
    expect(r.limited).toMatchObject({ status: "failed", last_error_code: "rate_limited", provider_message_id: null, cost_vnd: null, attempts: 0 });
    expect(r.calls).toBe(3);
    expect(r.audit).toEqual([
      {
        action: "message.rate_limited",
        entity_type: "message",
        entity_id: r.limitedId,
        branch_id: r.branch,
        actor_type: "system",
        data: { recentCount: 2, maxCount: 2, windowHours: 24 },
      },
    ]);
  });

  it("counts by phone number: a student whose own phone is the parent's is the same recipient", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      // The student's own phone is the parent's number.
      await tx.execute(sql`update student set phone = (select phone from guardian where id = ${p.guardian_id}) where id = ${p.student_id}`);
      const toParent = await insertMessage(tx, "absent_notice", p, "guardian", A, "phone1");
      const toStudent = await insertMessage(tx, "absent_notice", p, "student", A, "phone2");
      const elsewhere = await insertMessage(tx, "absent_notice", p, "guardian", A, "phone3");
      // As the worker leaves them: one sent within the window, one sent 2 days before.
      await setRequestContext(tx, system());
      await tx.execute(
        sql`update message set status = 'sending', channel = 'fake', rendered_text = 'x', attempts = 1,
                   last_attempt_at = ${minutes(MORNING, -60).toISOString()}::timestamptz where id in (${toStudent}, ${elsewhere})`,
      );
      await tx.execute(sql`update message set status = 'sent', sent_at = ${minutes(MORNING, -60).toISOString()}::timestamptz, cost_vnd = 0 where id = ${toStudent}`);
      await tx.execute(sql`update message set status = 'sent', sent_at = ${minutes(MORNING, -48 * 60).toISOString()}::timestamptz, cost_vnd = 0 where id = ${elsewhere}`);
      const [rate] = await rows<{ recent_count: number; max_per_recipient: number; window_hours: number }>(
        tx,
        sql`select * from app_message_recipient_rate(${toParent}, ${MORNING.toISOString()}::timestamptz)`,
      );
      return rate;
    });
    expect(r).toEqual({ recent_count: 1, max_per_recipient: 20, window_hours: 24 });
  });

  it("counts calls open or unknown within the window, not their late failures or older calls", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      const target = await insertMessage(tx, "absent_notice", p, "guardian", A, "open0");
      const ids: string[] = [];
      for (const o of ["open1", "open2", "open3", "open4", "open5"]) ids.push(await insertMessage(tx, "absent_notice", p, "guardian", A, o));
      const [sending, unknown, resolvedFailed, resolvedSent, old] = ids;
      await setRequestContext(tx, system());
      const at = (m: number) => sql`${minutes(MORNING, m).toISOString()}::timestamptz`;
      await tx.execute(
        sql`update message set status = 'sending', channel = 'fake', rendered_text = 'x', attempts = 1, last_attempt_at = ${at(-30)}
             where id in (${sending}, ${unknown}, ${resolvedFailed}, ${resolvedSent})`,
      );
      await tx.execute(
        sql`update message set status = 'sending', channel = 'fake', rendered_text = 'x', attempts = 1, last_attempt_at = ${at(-25 * 60)}
             where id = ${old}`,
      );
      await tx.execute(
        sql`update message set status = 'failed', last_error_code = 'send_unknown' where id in (${unknown}, ${resolvedFailed}, ${resolvedSent})`,
      );
      // Late outcomes (message_guard's one admitted change): a failure is not counted, a success
      // counts once, by sent_at.
      await tx.execute(sql`update message set last_error_code = 'send_failed' where id = ${resolvedFailed}`);
      await tx.execute(sql`update message set status = 'sent', sent_at = ${at(-5)}, cost_vnd = 0 where id = ${resolvedSent}`);
      const [rate] = await rows<{ recent_count: number }>(
        tx,
        sql`select recent_count from app_message_recipient_rate(${target}, ${MORNING.toISOString()}::timestamptz)`,
      );
      return rate.recent_count;
    });
    // sending + unknown + resolvedSent; not resolvedFailed, not the call 25 hours ago.
    expect(r).toBe(3);
  });

  it("app_message_recipient_rate: the worker only; nothing of another tenant (as iem_app)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      const id = await insertMessage(tx, "absent_notice", p, "guardian", A, "rate9");
      const q = sql`select * from app_message_recipient_rate(${id})`;
      const refused: Record<string, string | undefined> = {};
      for (const c of [staff("owner"), staff("branch_manager"), staff("teacher"), staff("accountant"), anonymous()]) {
        await setRequestContext(tx, c);
        refused[c.role ?? "anonymous"] = await sqlState(tx, q);
      }
      await setRequestContext(tx, system(B));
      const other = await rows(tx, q);
      await setRequestContext(tx, system());
      const own = await rows(tx, q);
      return { refused, other: other.length, own: own.length };
    });
    expect(r.refused).toEqual({ owner: "42501", branch_manager: "42501", teacher: "42501", accountant: "42501", anonymous: "42501" });
    expect(r.other).toBe(0);
    expect(r.own).toBe(1);
  });
});

describe("rollback of 0045", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0045_message_queue_followups.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0045_message_queue_followups.sql"), "utf8");
  // 0047 (#78) re-states the audit action CHECK (0045's list + setting.changed): rolled back
  // first and re-applied last, as `pnpm db:rollback` would.
  const up47 = readFileSync(path.join(DIR, "0047_tenant_settings.sql"), "utf8");
  const down47 = readFileSync(path.join(DIR, "down", "0047_tenant_settings.sql"), "utf8");
  // 0049 (#88) does the same (0047's list + registration_form.printed): rolled back before 0047
  // and re-applied after it.
  const up49 = readFileSync(path.join(DIR, "0049_registration_form.sql"), "utf8");
  const down49 = readFileSync(path.join(DIR, "down", "0049_registration_form.sql"), "utf8");
  // 0050 (#114) re-states it too (0049's list + the refund, transfer, pause and follow-up task
  // actions): rolled back first and re-applied last. Its rollback refuses while refunds,
  // transfers, pauses or tasks exist, so the seeded ones are removed first (rolled back too).
  const up50 = readFileSync(path.join(DIR, "0050_refunds_transfers_pauses.sql"), "utf8");
  const down50 = readFileSync(path.join(DIR, "down", "0050_refunds_transfers_pauses.sql"), "utf8");
  // 0056 (#120) re-states it again (0050's list + enrolment.overdue_override) and replaces
  // app_audit_action_category: rolled back before 0050 and re-applied after it.
  const up56 = readFileSync(path.join(DIR, "0056_overdue_enrolment_block.sql"), "utf8");
  const down56 = readFileSync(path.join(DIR, "down", "0056_overdue_enrolment_block.sql"), "utf8");
  const clear50 = `ALTER TABLE follow_up_task NO FORCE ROW LEVEL SECURITY; ALTER TABLE pause NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE transfer_amount NO FORCE ROW LEVEL SECURITY; ALTER TABLE transfer NO FORCE ROW LEVEL SECURITY;
    ALTER TABLE refund NO FORCE ROW LEVEL SECURITY; ALTER TABLE commission_accrual_job NO FORCE ROW LEVEL SECURITY;
    DELETE FROM follow_up_task; DELETE FROM pause; DELETE FROM transfer_amount; DELETE FROM transfer;
    DELETE FROM commission_accrual_job WHERE refund_id IS NOT NULL; DELETE FROM refund;
    ALTER TABLE commission_accrual_job FORCE ROW LEVEL SECURITY;`;
  let pg: postgres.Sql;
  beforeAll(() => {
    pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await pg?.end();
  });
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select count(*)::int from pg_proc where proname = 'app_message_recipient_rate') as fns,
                      (select string_agg(conname || ':' || pg_get_constraintdef(oid), ' ' order by conname)
                         from pg_constraint where conrelid in ('message'::regclass, 'audit_log'::regclass) and contype = 'c') as checks,
                      (select count(*)::int from pg_indexes
                        where indexname in ('message_tenant_sent_at_idx', 'message_tenant_open_attempt_idx')) as idx,
                      (select md5(prosrc) from pg_proc where proname = 'message_guard') as guard,
                      (select bool_and(relforcerowsecurity) from pg_class where oid in ('message'::regclass, 'audit_log'::regclass)) as forced`
    )[0] as { fns: number; checks: string; idx: number; guard: string; forced: boolean };
  class Done extends Error {}

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: Awaited<ReturnType<typeof state>>[] = [];
    try {
      await pg.begin(async (tx) => {
        seen.push(await state(tx));
        await dropAuditRowsOutside(tx, [down56, down50, down49, down47, downSql]);
        await dropMessagesRefusedByRollback(tx); // messages other files committed with newer codes make the downs refuse
        await tx.unsafe(ROLLBACK_0055); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059, 0057, 0056, then 0055
        await tx.unsafe(clear50);
        await tx.unsafe(down50);
        await tx.unsafe(down49);
        await tx.unsafe(down47);
        await tx.unsafe(downSql);
        seen.push(await state(tx));
        await tx.unsafe(upSql);
        await tx.unsafe(up47);
        await tx.unsafe(up49);
        await tx.unsafe(up50);
        await tx.unsafe(UP_0055);
        await tx.unsafe(up56);
        await tx.unsafe(UP_0057);
        await tx.unsafe(UP_0059);
        await tx.unsafe(UP_0060_ALONE); // not 0067: 0052 and 0053, which it needs, are not rolled back and re-applied here
        await tx.unsafe(UP_0061); // 0061's file only
        await tx.unsafe(UP_0063);
        await tx.unsafe(UP_0064);
        await tx.unsafe(REAPPLY_0068); // 0068, 0070, 0072, 0073, 0075, then 0077 (none needs 0052, 0053 or 0067); 0056, 0057, 0059, 0061, 0068, 0070, 0072, 0075 and 0077 add audit actions (0073 none): back to the state before
        seen.push(await state(tx));
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    }
    expect(seen.map((s) => [s.fns, s.idx, s.forced])).toEqual([
      [1, 2, true],
      [0, 0, true],
      [1, 2, true],
    ]);
    for (const gone of ["internal_error", "send_unknown", "rate_limited", "message.send_unknown", "message.send_resolved", "message_sending_check"]) {
      expect(seen[1].checks).not.toContain(gone);
    }
    expect(seen[1].checks).toContain("portal.link_sign_in");
    expect(seen[1].checks).not.toContain("setting.changed");
    expect(seen[1].checks).not.toContain("registration_form.printed");
    expect(seen[1].guard).not.toBe(seen[0].guard);
    expect(seen[2]).toEqual(seen[0]);
  });

  it("refuses while a message uses a new code, or audit_log holds a new action", async () => {
    const attempt = async (setup: (tx: postgres.TransactionSql) => Promise<unknown>) => {
      try {
        await pg.begin(async (tx) => {
          await setup(tx);
          await tx.unsafe(downSql);
          throw new Done();
        });
      } catch (e) {
        if (e instanceof Done) return "rolled back";
        return (e as Error).message;
      }
      return "?";
    };
    const audits: string[] = [];
    for (const action of ["message.send_unknown", "message.send_resolved", "message.rate_limited"]) {
      audits.push(
        await attempt(async (tx) => {
          await dropMessagesRefusedByRollback(tx); // the message check comes first: other files' messages must not hide the audit one
          await tx`alter table audit_log no force row level security`;
          await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', ${action}, 'message')`;
          await tx`alter table audit_log force row level security`;
        }),
      );
    }
    const code = await attempt(async (tx) => {
      await dropMessagesRefusedByRollback(tx);
      await tx`alter table message no force row level security`;
      // Own the queued message instead of relying on one that other files have not consumed or committed.
      await tx`alter table student no force row level security`;
      await tx`alter table student_guardian no force row level security`;
      await tx`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
               select sg.tenant_id, s.branch_id, 'consent_request', 'guardian', s.id, sg.guardian_id, 'student', s.id, 'test0045_rollback'
                 from student_guardian sg join student s on s.tenant_id = sg.tenant_id and s.id = sg.student_id
                where sg.tenant_id = ${A.id} limit 1`;
      await tx`alter table student force row level security`;
      await tx`alter table student_guardian force row level security`;
      const n = (await tx`update message set status = 'failed', last_error_code = 'internal_error' where occasion = 'test0045_rollback'`).count;
      if (n !== 1) throw new Error(`expected one failed message to be made, got ${n}`);
      await tx`alter table message force row level security`;
    });
    for (const audit of audits) expect(audit).toMatch(/audit_log has message\.\* entries/);
    expect(code).toMatch(/messages use error codes added by it/);
  });
});
