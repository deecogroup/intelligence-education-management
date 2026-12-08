// The message queue worker against the database (issue #80, ADR 0011 §1, §3, §3a, §4, §7).
// Runs as the APP role. Each case runs inside one outer transaction that is rolled back: the
// worker's own transactions (withSystemActor) become savepoints of it, so nothing is kept.
// Facts are set up the staff way (as the owner), then the worker runs as the system actor.
import { sql } from "drizzle-orm";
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
import { sweepTenant } from "@/lib/messaging/queue/sweep";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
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
async function pick(tx: Tx, relatedType: string, skip = 0): Promise<Pick> {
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
  const [r] = await rows<Pick>(tx, sql`${q[relatedType]} order by 2, 1, 4 limit 1 offset ${skip}`);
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
async function insertMessage(tx: Tx, type: MessageType, p: Pick, kind: "guardian" | "student" = "guardian", t: SeedTenant = A) {
  const id = newId();
  await setRequestContext(tx, system(t));
  await tx.execute(
    sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                             related_type, related_id, occasion)
        values (${id}, ${t.id}, ${p.branch_id}, ${type}, ${kind}, ${p.student_id},
                ${kind === "guardian" ? p.guardian_id : null}, ${MESSAGE_RELATED_TYPE_OF[type]}, ${p.related_id}, 'test0080')`,
  );
  return id;
}

/** As the owner: the student's latest `messages` consent decision. */
async function consent(tx: Tx, studentId: string, decision: "granted" | "withdrawn", t: SeedTenant = A) {
  await setRequestContext(tx, staff("owner", t));
  await tx.execute(
    sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
        values (${t.id}, ${studentId}, 'messages', ${decision}, 'staff', 'test-80', ${userOf("owner", t).id})`,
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
};
async function readMessage(tx: Tx, id: string, t: SeedTenant = A): Promise<MessageRow> {
  await setRequestContext(tx, system(t));
  const [r] = await rows<MessageRow>(
    tx,
    sql`select status, channel, attempts, last_error_code, rendered_text, cost_vnd::text, provider_message_id,
               send_after, template_id, default_template_id, recipient_kind, guardian_id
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
      const p = await pick(tx, "class_session");
      const jobs = recordingJobs();
      const input = {
        type: "absent_notice" as const,
        branchId: p.branch_id,
        studentId: p.student_id,
        recipient: { kind: "guardian" as const, guardianId: p.guardian_id },
        relatedId: p.related_id,
      };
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
      return { n, jobs: jobs.sent.length, keyed: jobs.sent.some((j) => j.payload.messageId === id), outcomes };
    });
    // The seed already holds a sent absent notice for one such record; either way exactly one row.
    expect(r.n).toBe(1);
    // Only an insert that made a row sends a job, so the repeat sends none (at most one job in all).
    expect(r.jobs).toBeLessThanOrEqual(1);
    expect(r.outcomes.every((o) => o === "not_found")).toBe(true);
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

  it("sends the consent request without consent (exempt)", async () => {
    const r = await scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const p = await pick(tx, "class_session");
      await consent(tx, p.student_id, "withdrawn");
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
  it("is recorded as an attempt with the retry schedule, then fails send_failed instead of looping", async () => {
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
      { outcome: "retry_scheduled", status: "queued", attempts: 1, code: "send_failed", next: "1" },
      { outcome: "retry_scheduled", status: "queued", attempts: 2, code: "send_failed", next: "5" },
      { outcome: "retry_scheduled", status: "queued", attempts: 3, code: "send_failed", next: "30" },
      { outcome: "failed", status: "failed", attempts: 4, code: "send_failed", next: null },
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
    // The message itself cannot render yet (the previous start of a moved session is not recorded
    // until slice C, so it fails value_missing; see 0033), so the link is minted the way the worker
    // does, for a real schedule_change message, and opened.
    const r = await scenario(async (tx) => {
      const { studentId, session: cs } = await placedSession(tx, false);
      const id = await insertMessage(tx, "schedule_change", { related_id: cs.id, student_id: studentId, branch_id: cs.branch_id, guardian_id: portal.guardianId });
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
      await tx.execute(sql`update message set status = 'sending' where id = ${sending}`);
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
