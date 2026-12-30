// Reading parents' Zalo messages (issue #136, ADR 0030 §2-§5) against the real database, as the APP role, with the
// fake AI. Each case is rolled back: the service runs its transactions as savepoints of one outer transaction
// (two jobs at once need real transactions; see absence-messages-concurrency.test.ts). Made-up data only.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { setRequestContext } from "@/db/tenant";
import { processInboundMessages, sweepAbsenceConversations } from "@/features/absence-messages/service";
import type { ProcessDeps } from "@/features/absence-messages/types";
import { createFakeAbsenceAi } from "@/lib/ai/absence/fake";
import type { AbsenceAiInput, AbsenceAiProvider } from "@/lib/ai/absence/types";
import { buildAbsenceQuickReply } from "@/lib/messaging/inbound/quick-reply";
import { storeInboundMessage } from "@/lib/messaging/inbound/store";
import type { QueueChannel, QueueChannelMessage, QueueChannelResult } from "@/lib/messaging/queue/channels";
import { deliverMessage } from "@/lib/messaging/queue/deliver";
import { createStaffLinkCode, removeZaloLinks } from "@/lib/messaging/zalo-link/links";
import { A, B, addDays, family, rows, staff, system, type Family, type SeedTenant } from "./absence-family";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function scenario(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await app.db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
}

const HOUR = 3_600_000;

async function setting(tx: Tx, t: SeedTenant, key: string, value: unknown) {
  await setRequestContext(tx, staff("owner", t));
  await tx.execute(sql`delete from tenant_setting where key = ${key}`);
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${t.id}, ${key}, ${JSON.stringify(value)}::jsonb)`);
  await setRequestContext(tx, system(t));
}

async function consent(tx: Tx, t: SeedTenant, student: string, guardian: string, scopes: readonly string[], decision = "granted") {
  await setRequestContext(tx, staff("owner", t));
  for (const scope of scopes) {
    await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id, note)
                         values (${t.id}, ${student}, ${guardian}, ${scope}, ${decision}, 'staff', 'test', ${staff("owner", t).userId},
                                 ${decision === "withdrawn" ? "Theo yêu cầu (mẫu)" : null})`);
  }
  await setRequestContext(tx, system(t));
}

/** A second enrolled child of the parent, on the same class. */
async function sibling(tx: Tx, f: Family, t: SeedTenant = A, name = "Nguyễn Thị Dung (Mẫu)"): Promise<string> {
  await setRequestContext(tx, staff("owner", t));
  const course = t.records.courses[0].id;
  const [{ id }] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, status, full_name)
                                                 values (${t.id}, ${f.branch}, ${`AC-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name}) returning id`);
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
                                             values (${t.id}, ${f.branch}, ${id}, ${course}, '2020-01-01') returning id`);
  await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
                       values (${t.id}, ${f.branch}, ${f.classId}, ${e.id}, ${id}, '2020-01-01')`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${t.id}, ${id}, ${f.guardian}, 'mother')`);
  await setRequestContext(tx, system(t));
  return id;
}

/** A family that agreed to everything, at a center that agreed to AI. */
async function setup(tx: Tx, t: SeedTenant = A): Promise<Family> {
  const f = await family(tx, t);
  await consent(tx, t, f.an, f.guardian, ["messages", "data_use"]);
  await setting(tx, t, "absence.ai_enabled", true);
  return f;
}

async function incoming(tx: Tx, f: Family, content: { text?: string; button?: Parameters<typeof buildAbsenceQuickReply>[0] }, t: SeedTenant = A, ago = 0) {
  await setRequestContext(tx, system(t));
  const payload = content.button ? { kind: "absence", version: 1, ...content.button } : null;
  const [{ id }] = await rows<{ id: string }>(
    tx,
    sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, matched_guardian_id, body, payload, received_at, created_at, status)
        values (${t.id}, 'zalo', ${`test136-${randomUUID()}`}, 'fake-zalo-test', ${f.guardian}, ${content.text ?? null},
                ${payload ? JSON.stringify(payload) : null}::jsonb, clock_timestamp() - ${`${ago} seconds`}::interval,
                clock_timestamp() - ${`${ago} seconds`}::interval, 'received') returning id`,
  );
  return id;
}

type Sent = { deliver: string[]; process: string[] };
function deps(tx: Tx, over: Partial<ProcessDeps> = {}): ProcessDeps & { sent: Sent; asked: AbsenceAiInput[] } {
  const sent: Sent = { deliver: [], process: [] };
  const asked: AbsenceAiInput[] = [];
  const fake = createFakeAbsenceAi();
  const ai: AbsenceAiProvider = { name: "fake", extract: (input, signal) => (asked.push(input), fake.extract(input, signal)) };
  return {
    ai,
    jobs: {
      sendDeliver: async (_tx, p) => void sent.deliver.push(p.messageId),
      sendInboundProcess: async (_tx, p) => void sent.process.push(p.guardianId),
    },
    db: tx as unknown as Db,
    ...over,
    sent,
    asked,
  };
}
const run = (f: Family, d: ProcessDeps, t: SeedTenant = A) => processInboundMessages({ tenantId: t.id, guardianId: f.guardian }, d);

const conversations = async (tx: Tx, f: Family, t: SeedTenant = A) => {
  await setRequestContext(tx, system(t));
  return rows<{ id: string; state: string; reason: string | null; student_id: string | null; asked: number; extracted: Record<string, unknown> }>(
    tx,
    sql`select id, state, review_reason as reason, student_id, follow_ups_asked as asked, extracted from absence_conversation
         where guardian_id = ${f.guardian} order by created_at, state`,
  );
};
const inbound = async (tx: Tx, id: string) =>
  (await rows<{ status: string; conversation: string | null; attempts: number }>(tx, sql`select status, absence_conversation_id as conversation, process_attempts as attempts from inbound_message where id = ${id}`))[0];
const messages = async (tx: Tx, f: Family, t: SeedTenant = A) => {
  await setRequestContext(tx, system(t));
  return rows<{ id: string; type: string; status: string; student_id: string; guardian_id: string; occasion: string; params: Record<string, string> }>(
    tx,
    sql`select id, message_type as type, status, student_id, guardian_id, occasion, params from message
         where guardian_id = ${f.guardian} and message_type like 'absence%' order by occasion, created_at`,
  );
};
const reports = async (tx: Tx, f: Family, t: SeedTenant = A) => {
  await setRequestContext(tx, staff("owner", t));
  const found = await rows<{ student_id: string; from_date: string; to_date: string; reason: string; source: string; original_message: string | null }>(
    tx,
    sql`select student_id, from_date::text, to_date::text, reason, source, original_message from absence_report where student_id in (${f.an}, ${f.stranger}, ${f.left})`,
  );
  await setRequestContext(tx, system(t));
  return found;
};

describe.each([
  ["center A", A],
  ["center B", B],
])("a complete message (%s)", (_name, t) => {
  it("records a Zalo absence, pre-marks the roster, confirms once and keeps message and conversation (AC1, AC4)", () =>
    scenario(async (tx) => {
      const f = await setup(tx, t);
      const id = await incoming(tx, f, { text: "Mai con nghỉ nhé, bị sốt" }, t);
      const d = deps(tx);
      expect(await run(f, d, t)).toBe("recorded");
      const tomorrow = addDays(f.today, 1);
      expect(await reports(tx, f, t)).toEqual([{ student_id: f.an, from_date: tomorrow, to_date: tomorrow, reason: "Ốm", source: "zalo", original_message: null }]);
      expect(await rows(tx, sql`select student_id from app_session_absences(${f.s1}) where student_id = ${f.an}`)).toHaveLength(1);
      const [conv] = await conversations(tx, f, t);
      expect(conv).toMatchObject({ state: "completed", student_id: f.an, asked: 0 });
      expect(await inbound(tx, id)).toEqual({ status: "processed", conversation: conv.id, attempts: 1 });
      const [confirmation, ...more] = await messages(tx, f, t);
      expect(more).toEqual([]);
      expect(confirmation).toMatchObject({ type: "absence_confirmation", guardian_id: f.guardian, student_id: f.an });
      expect(d.sent).toEqual({ deliver: [confirmation.id], process: [] });
      await setRequestContext(tx, staff("owner", t));
      const audit = await rows<{ actor_type: string; data: Record<string, unknown> }>(
        tx,
        sql`select actor_type, data from audit_log where action = 'absence.recorded' and data->>'studentId' = ${f.an}`,
      );
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ actor_type: "system", data: { source: "zalo", lessonCount: 1 } });
      expect(JSON.stringify(audit)).not.toContain("Ốm");
      expect(await run(f, d, t), "nothing left").toBe("nothing_to_do");
    }));
});

describe("questions", () => {
  it("asks which child, then records the pressed one with one confirmation (AC2)", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const second = await sibling(tx, f);
      await consent(tx, A, second, f.guardian, ["messages", "data_use"]);
      const first = await incoming(tx, f, { text: "Mai con nghỉ nhé, bị sốt" });
      const d = deps(tx);
      expect(await run(f, d)).toBe("asked");
      expect(await reports(tx, f)).toEqual([]);
      const [conv] = await conversations(tx, f);
      expect(conv).toMatchObject({ state: "awaiting_reply", student_id: null, asked: 1 });
      expect(conv.extracted).toEqual({ fromDate: addDays(f.today, 1), toDate: addDays(f.today, 1), reason: "sick", asked: ["student"] });
      expect(await messages(tx, f)).toMatchObject([{ type: "absence_follow_up", occasion: "q1", params: { thong_tin_thieu: "học viên" } }]);
      expect((await inbound(tx, first)).status).toBe("processed");

      await incoming(tx, f, { button: { studentId: f.an } });
      expect(await run(f, d)).toBe("recorded");
      expect(d.asked, "a pressed button needs no AI").toHaveLength(1);
      expect((await conversations(tx, f))[0]).toMatchObject({ id: conv.id, state: "completed", student_id: f.an });
      expect((await messages(tx, f)).filter((m) => m.type === "absence_confirmation")).toHaveLength(1);
      expect(await reports(tx, f)).toHaveLength(1);
    }));

  it("asks for exactly what is missing, twice at most, then hands to staff (AC3)", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const d = deps(tx);
      await incoming(tx, f, { text: "Cho con xin nghỉ ạ" });
      expect(await run(f, d)).toBe("asked");
      await incoming(tx, f, { text: "vì ốm" });
      expect(await run(f, d)).toBe("asked");
      expect(d.asked[1].asked).toEqual(["dates", "reason"]);
      const sent = await messages(tx, f);
      expect(sent.map((m) => [m.occasion, m.params.thong_tin_thieu, m.status])).toEqual([
        ["q1", "ngày vắng và lý do", "cancelled"],
        ["q2", "ngày vắng", "queued"],
      ]);
      await incoming(tx, f, { text: "xin nghỉ ạ" });
      expect(await run(f, d)).toBe("review");
      expect(await conversations(tx, f)).toMatchObject([{ state: "needs_review", reason: "follow_ups_used", asked: 2 }]);
      expect(await messages(tx, f)).toHaveLength(2);
      expect(await reports(tx, f)).toEqual([]);
    }));

  it.each([
    ["from the start", "Cho con xin nghỉ ạ", null],
    ["for a day without a class", null, "button"],
  ])("switched off %s: staff at once, and nothing is filed (#678)", (_name, text, button) =>
    scenario(async (tx) => {
      const f = await setup(tx);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
                           values (${A.id}, 'absence_follow_up', 'automatic', false, ${staff("owner").userId})
                           on conflict (tenant_id, message_type) do update set enabled = false`);
      await setRequestContext(tx, system());
      const id = await incoming(tx, f, button ? { button: { fromDate: addDays(f.today, 2), reason: "sick" } } : { text: text! });
      const d = deps(tx);
      expect(await run(f, d)).toBe("review");
      expect(await conversations(tx, f)).toMatchObject([{ state: "needs_review", reason: "questions_off", asked: 0 }]);
      expect(await inbound(tx, id)).toMatchObject({ status: "needs_review" });
      expect(await messages(tx, f)).toEqual([]);
      expect(d.sent.deliver).toEqual([]);
    }));

  it.each([
    ["is still waiting to be sent", "held_quiet_hours", "cancelled"],
    ["was skipped at sending", "skipped_disabled", "skipped_disabled"],
  ])("switched off while the question %s: staff as questions_off, not no_answer (#678)", (_name, before, after) =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const d = deps(tx);
      await incoming(tx, f, { text: "Cho con xin nghỉ ạ" });
      expect(await run(f, d)).toBe("asked");
      await tx.execute(sql`update message set status = ${before} where guardian_id = ${f.guardian} and message_type = 'absence_follow_up'`);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
                           values (${A.id}, 'absence_follow_up', 'automatic', false, ${staff("owner").userId})
                           on conflict (tenant_id, message_type) do update set enabled = false`);
      await setRequestContext(tx, system());
      // Long after the answer was due: still not the parent's silence.
      expect(await sweepAbsenceConversations(A.id, { ...d, now: () => new Date(Date.now() + 25 * HOUR) })).toEqual({ requeued: 0, toReview: 1 });
      expect(await conversations(tx, f)).toMatchObject([{ state: "needs_review", reason: "questions_off" }]);
      expect(await messages(tx, f)).toMatchObject([{ status: after }]);
    }));

  it("switched off after the question was sent: the wait goes on", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const d = deps(tx);
      await incoming(tx, f, { text: "Cho con xin nghỉ ạ" });
      await run(f, d);
      await tx.execute(sql`update message set status = 'sent', sent_at = now(), channel = 'zalo', rendered_text = 'Mẫu', cost_vnd = 0 where guardian_id = ${f.guardian} and message_type = 'absence_follow_up'`);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
                           values (${A.id}, 'absence_follow_up', 'automatic', false, ${staff("owner").userId})
                           on conflict (tenant_id, message_type) do update set enabled = false`);
      await setRequestContext(tx, system());
      expect(await sweepAbsenceConversations(A.id, d)).toEqual({ requeued: 0, toReview: 0 });
      expect(await conversations(tx, f)).toMatchObject([{ state: "awaiting_reply" }]);
    }));

  it("the center can allow no question", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      await setting(tx, A, "absence.max_follow_ups", 0);
      await incoming(tx, f, { text: "Cho con xin nghỉ ạ" });
      expect(await run(f, deps(tx))).toBe("review");
      expect(await conversations(tx, f)).toMatchObject([{ reason: "follow_ups_used", asked: 0 }]);
    }));

  it("another family's child in a button is ignored", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      await sibling(tx, f);
      await incoming(tx, f, { button: { studentId: f.stranger, fromDate: addDays(f.today, 1), reason: "sick" } });
      expect(await run(f, deps(tx))).toBe("asked");
      expect(await conversations(tx, f)).toMatchObject([{ student_id: null, extracted: { asked: ["student"] } }]);
      expect(await reports(tx, f)).toEqual([]);
    }));

  it("asks again for a day without a class, and names it when no question is left", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const d = deps(tx);
      await incoming(tx, f, { button: { fromDate: addDays(f.today, 2), reason: "sick" } });
      expect(await run(f, d)).toBe("asked");
      expect(await conversations(tx, f)).toMatchObject([{ state: "awaiting_reply", extracted: { reason: "sick", asked: ["dates"] } }]);
      await setting(tx, A, "absence.max_follow_ups", 1);
      await incoming(tx, f, { button: { fromDate: addDays(f.today, 2) } });
      expect(await run(f, d)).toBe("review");
      expect(await conversations(tx, f)).toMatchObject([{ state: "needs_review", reason: "no_sessions" }]);
    }));

  it.each([
    ["a past day", -1, "in_past"],
    ["a class already begun", 0, "session_started"],
  ])("%s goes to staff without a word to the parent", (_name, offset, reason) =>
    scenario(async (tx) => {
      const f = await setup(tx);
      await incoming(tx, f, { button: { fromDate: addDays(f.today, offset), reason: "sick" } });
      expect(await run(f, deps(tx))).toBe("review");
      expect(await conversations(tx, f)).toMatchObject([{ state: "needs_review", reason }]);
      expect(await messages(tx, f)).toEqual([]);
    }));

  it("an unanswered question goes to staff with the sweep", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const d = deps(tx);
      const id = await incoming(tx, f, { text: "Cho con xin nghỉ ạ" });
      await run(f, d);
      expect(await sweepAbsenceConversations(A.id, d)).toEqual({ requeued: 0, toReview: 0 });
      expect(await sweepAbsenceConversations(A.id, { ...d, now: () => new Date(Date.now() + 25 * HOUR) })).toEqual({ requeued: 0, toReview: 1 });
      expect(await conversations(tx, f)).toMatchObject([{ state: "needs_review", reason: "no_answer" }]);
      expect((await inbound(tx, id)).status).toBe("processed");
    }));
});

describe("once staff have it", () => {
  it("asks nothing, and records a message that is complete by itself in a new conversation", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const d = deps(tx);
      await incoming(tx, f, { button: { fromDate: addDays(f.today, -1), reason: "sick" } });
      await run(f, d);
      const [theirs] = await conversations(tx, f);
      const partial = await incoming(tx, f, { text: "Con xin nghỉ nữa ạ" });
      expect(await run(f, d)).toBe("review");
      expect(await inbound(tx, partial)).toMatchObject({ status: "needs_review", conversation: theirs.id });
      const thanks = await incoming(tx, f, { text: "Cảm ơn trung tâm" });
      expect(await run(f, d)).toBe("to_staff");
      expect(await inbound(tx, thanks)).toMatchObject({ conversation: theirs.id });
      expect(await messages(tx, f)).toEqual([]);
      await incoming(tx, f, { text: "Mai con nghỉ vì ốm" });
      expect(await run(f, d)).toBe("recorded");
      expect((await conversations(tx, f)).map((c) => c.state).sort()).toEqual(["completed", "needs_review"]);
    }));
});

describe("what goes to the AI, and what never does (AC5, AC6)", () => {
  it("sends exactly the input's keys, with no phone number, id or family name", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const second = await sibling(tx, f);
      await consent(tx, A, second, f.guardian, ["data_use"]);
      const [{ phone }] = await rows<{ phone: string }>(tx, (await setRequestContext(tx, staff("owner")), sql`select phone from guardian where id = ${f.guardian}`));
      await setRequestContext(tx, system());
      await incoming(tx, f, { text: `Bé An mai nghỉ vì ốm, gọi mẹ ${phone} hoặc me@example.invalid` });
      const d = deps(tx);
      expect(await run(f, d)).toBe("recorded");
      const [input] = d.asked;
      expect(Object.keys(input).sort()).toEqual(["asked", "children", "text", "today"]);
      expect(input.children.map((c) => Object.keys(c).sort())).toEqual([["givenName", "ref", "sessionDates"], ["givenName", "ref", "sessionDates"]]);
      // In the order of the full names.
      expect(input.children.map((c) => [c.ref, c.givenName])).toEqual([["c1", "Dung"], ["c2", "An"]]);
      expect(input.children[0].sessionDates).toContain(addDays(f.today, 1));
      const all = JSON.stringify(input);
      for (const secret of [phone, "example.invalid", "Nguyễn", f.an, second, f.guardian, A.id]) expect(all).not.toContain(secret);
    }));

  it.each([
    ["not about an absence", async () => {}, "Cho hỏi lịch học tuần sau ạ?", 1],
    ["the center has not agreed to AI", (tx: Tx) => setting(tx, A, "absence.ai_enabled", false), "Mai con nghỉ vì ốm", 0],
    ["a child without consent for data use", async (tx: Tx, f: Family) => void (await sibling(tx, f)), "Mai con nghỉ vì ốm", 0],
    ["a text over the limit", async () => {}, `Mai con nghỉ vì ốm ${"a ".repeat(600)}`, 0],
  ])("%s: nothing is recorded and staff get the message", (_name, arrange, text, calls) =>
    scenario(async (tx) => {
      const f = await setup(tx);
      await arrange(tx, f);
      const id = await incoming(tx, f, { text });
      const d = deps(tx);
      expect(await run(f, d)).toBe("to_staff");
      expect(d.asked).toHaveLength(calls);
      expect(await inbound(tx, id)).toMatchObject({ status: "needs_review", conversation: null });
      expect(await conversations(tx, f)).toEqual([]);
      expect(await reports(tx, f)).toEqual([]);
      expect(await messages(tx, f)).toEqual([]);
    }));

  it("without a provider free text goes to staff and buttons still work", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const text = await incoming(tx, f, { text: "con nghỉ" });
      await incoming(tx, f, { button: { fromDate: addDays(f.today, 1), reason: "family" } });
      expect(await run(f, deps(tx, { ai: null }))).toBe("recorded");
      expect((await inbound(tx, text)).status).toBe("needs_review");
      expect(await reports(tx, f)).toMatchObject([{ reason: "Việc gia đình" }]);
    }));

  it("stops at 20 calls for one parent in a day", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      for (let i = 0; i < 20; i++) await incoming(tx, f, { text: "xin chào" });
      await tx.execute(sql`update inbound_message set status = 'processed', process_attempts = 1 where matched_guardian_id = ${f.guardian}`);
      await incoming(tx, f, { text: "Mai con nghỉ vì ốm" });
      const d = deps(tx);
      expect(await run(f, d)).toBe("to_staff");
      expect(d.asked).toEqual([]);
    }));

  it("a failing provider goes to staff with a reason", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const id = await incoming(tx, f, { text: "Mai con nghỉ vì ốm" });
      const ai: AbsenceAiProvider = { name: "fake", extract: async () => ({ intent: "absence" }) };
      expect(await run(f, deps(tx, { ai }))).toBe("review");
      expect(await conversations(tx, f)).toMatchObject([{ state: "needs_review", reason: "ai_error" }]);
      expect((await inbound(tx, id)).status).toBe("needs_review");
    }));

  it("no child with consent for messages: no question, staff", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      await consent(tx, A, f.an, f.guardian, ["messages"], "withdrawn");
      await incoming(tx, f, { text: "Cho con xin nghỉ ạ" });
      expect(await run(f, deps(tx))).toBe("review");
      expect(await conversations(tx, f)).toMatchObject([{ reason: "no_consent" }]);
      expect(await messages(tx, f)).toEqual([]);
    }));

  it("a message the job failed on three times goes to staff", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const id = await incoming(tx, f, { text: "Mai con nghỉ vì ốm" });
      await tx.execute(sql`update inbound_message set process_attempts = 3 where id = ${id}`);
      const d = deps(tx);
      expect(await run(f, d)).toBe("review");
      expect(d.asked).toEqual([]);
      expect(await conversations(tx, f)).toMatchObject([{ reason: "internal_error" }]);
    }));

  it("does nothing for a parent of another center", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const id = await incoming(tx, f, { text: "Mai con nghỉ vì ốm" });
      expect(await run(f, deps(tx), B)).toBe("nothing_to_do");
      await setRequestContext(tx, system());
      expect((await inbound(tx, id)).status).toBe("received");
    }));
});

describe("the sweep", () => {
  it("sends a lost job again, and never reads a message older than a day", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const lost = await incoming(tx, f, { text: "Mai con nghỉ" }, A, 120);
      const d = deps(tx);
      // The app's clock, a little after the row was written.
      expect(await sweepAbsenceConversations(A.id, d)).toEqual({ requeued: 1, toReview: 0 });
      expect(d.sent.process).toEqual([f.guardian]);
      const old = await incoming(tx, f, { text: "Con nghỉ" }, A, 25 * 3600);
      await sweepAbsenceConversations(A.id, d);
      expect(await inbound(tx, old)).toEqual({ status: "needs_review", conversation: null, attempts: 0 });
      expect((await inbound(tx, lost)).status).toBe("received");
      const other = await incoming(tx, f, { text: "Con nghỉ" }, A, 25 * 3600);
      expect(await run(f, d)).toBe("asked");
      expect(await inbound(tx, other)).toEqual({ status: "needs_review", conversation: null, attempts: 0 });
      expect(d.asked[0].text).toBe("Mai con nghỉ");
    }));
});

describe("storing a message queues its reading", () => {
  const sent = (externalId: string) => ({ accountId: "fake-oa", externalId, senderId: "fake-zalo-136", sentAt: null, content: { type: "text" as const, text: "Mai con nghỉ" } });

  async function linked(tx: Tx) {
    const f = await setup(tx);
    await tx.execute(sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source) values (${A.id}, 'zalo', 'fake-zalo-136', ${f.guardian}, 'simulator')`);
    return f;
  }

  it("for a linked parent, after ten seconds, only with the feature on, and once", () =>
    scenario(async (tx) => {
      const f = await linked(tx);
      const queued: [string, number][] = [];
      const jobs = { sendInboundProcess: async (_tx: Tx, p: { guardianId: string }, after?: Date) => void queued.push([p.guardianId, Math.round((after!.getTime() - Date.now()) / 1000)]) };
      const db = tx as unknown as Db;
      await storeInboundMessage(A.id, sent("test136-off"), db, { enabled: false, jobs });
      expect(queued).toEqual([]);
      await storeInboundMessage(A.id, sent("test136-on"), db, { enabled: true, jobs });
      await storeInboundMessage(A.id, sent("test136-on"), db, { enabled: true, jobs });
      await storeInboundMessage(A.id, { ...sent("test136-unknown"), senderId: "fake-nobody" }, db, { enabled: true, jobs });
      expect(queued).toEqual([[f.guardian, 10]]);
    }));

  it("keeps the message when the job cannot be sent, and the sweep sends it later", () =>
    scenario(async (tx) => {
      const f = await linked(tx);
      const jobs = { sendInboundProcess: async (sp: Tx) => void (await sp.execute(sql`select 1 / 0`)) };
      expect(await storeInboundMessage(A.id, sent("test136-lost"), tx as unknown as Db, { enabled: true, jobs })).toEqual({ outcome: "stored", matched: true });
      const d = deps(tx);
      expect(await sweepAbsenceConversations(A.id, { ...d, now: () => new Date(Date.now() + 5 * 60_000) })).toEqual({ requeued: 1, toReview: 0 });
      expect(d.sent.process).toEqual([f.guardian]);
    }));
});

describe("sending the answers (ADR 0030 §6)", () => {
  /** 10:00 or 23:00 at the center, the day after tomorrow: always more than an hour away. */
  const at = (hourUtc: number) => {
    const d = new Date(Date.now() + 48 * HOUR);
    d.setUTCHours(hourUtc, 0, 0, 0);
    return d;
  };
  const night = () => at(16);
  const day = () => at(3);

  function channels(zalo: QueueChannelResult = { ok: true, providerMessageId: "fake-z", costVnd: 0 }) {
    const got: (QueueChannelMessage & { route: string })[] = [];
    const channel = (route: "zalo" | "sms", result: QueueChannelResult): QueueChannel => ({
      name: "fake",
      route,
      send: async (m) => (got.push({ ...m, route }), result),
    });
    return { got, list: [channel("zalo", zalo), channel("sms", { ok: true, providerMessageId: "fake-s", costVnd: 0 })] };
  }

  async function deliver(tx: Tx, messageId: string, c: ReturnType<typeof channels>, now: Date) {
    const outcome = await deliverMessage(
      { tenantId: A.id, messageId },
      { channels: c.list, jobs: { sendDeliver: async () => {} }, now: () => now, rootDomain: () => "example.test", db: tx as unknown as Db },
    );
    await setRequestContext(tx, system());
    const [m] = await rows<{ status: string; error: string | null }>(tx, sql`select status, last_error_code as error from message where id = ${messageId}`);
    return { outcome, ...m };
  }

  /** A linked parent with one open question; `childName` adds a second child, so it asks which one. */
  async function question(tx: Tx, text = "Cho con xin nghỉ ạ", second = false) {
    const f = await setup(tx);
    if (second) await consent(tx, A, await sibling(tx, f), f.guardian, ["messages", "data_use"]);
    await tx.execute(sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source) values (${A.id}, 'zalo', 'fake-zalo-test', ${f.guardian}, 'simulator')`);
    await incoming(tx, f, { text });
    expect(await run(f, deps(tx))).toBe("asked");
    const [m] = await messages(tx, f);
    return { f, id: m.id };
  }

  it.each([
    [59, "sent", 1],
    [61, "held_quiet_hours", 0],
  ])("at night, %i minutes after the parent's last message: %s", (minutes, outcome, calls) =>
    scenario(async (tx) => {
      const { f, id } = await question(tx);
      const now = night();
      await incoming(tx, f, { text: "alo" }, A, Math.round((Date.now() - (now.getTime() - minutes * 60_000)) / 1000));
      const c = channels();
      expect((await deliver(tx, id, c, now)).outcome).toBe(outcome);
      expect(c.got).toHaveLength(calls);
    }));

  it("sends the question to the Zalo user who wrote, with a button per child and the form", () =>
    scenario(async (tx) => {
      const { f, id } = await question(tx, "Mai con nghỉ vì ốm", true);
      const c = channels();
      expect((await deliver(tx, id, c, day())).outcome).toBe("sent");
      expect(c.got).toMatchObject([{ route: "zalo", zaloUserId: "fake-zalo-test" }]);
      expect(c.got[0].text).not.toContain("Nguyễn");
      expect(c.got[0].buttons).toEqual([
        { kind: "quick_reply", title: "Nguyễn Thị Dung (Mẫu)", payload: expect.stringMatching(/^#iem\/absence\/1\?student=/) },
        { kind: "quick_reply", title: "Nguyễn Văn An (Mẫu)", payload: `#iem/absence/1?student=${f.an}` },
        { kind: "link", title: "Mở đơn báo vắng", url: expect.stringMatching(/^https?:\/\/[a-z0-9-]+\.example\.test\/portal\/absence$/) },
      ]);
    }));

  it("offers the next class days, then nothing for an older question", () =>
    scenario(async (tx) => {
      const { f, id } = await question(tx);
      const c = channels();
      await deliver(tx, id, c, new Date());
      // Both missing: the dates come first.
      expect(c.got[0]?.buttons?.map((b) => b.kind === "quick_reply" && b.payload)).toEqual([
        `#iem/absence/1?from=${addDays(f.today, 1)}&to=${addDays(f.today, 1)}`,
        `#iem/absence/1?from=${addDays(f.today, 3)}&to=${addDays(f.today, 3)}`,
        false,
      ]);
    }));

  it.each([
    ["the Zalo user is not linked any more", true, undefined, "channel_not_configured", 0],
    ["Zalo refuses it", false, { ok: false as const, error: "rejected" as const }, "rejected", 1],
  ])("a question never goes by SMS: %s", (_name, unlink, result, error, calls) =>
    scenario(async (tx) => {
      const { id } = await question(tx);
      if (unlink) await tx.execute(sql`delete from guardian_channel_link where external_user_id = 'fake-zalo-test'`);
      const c = channels(result);
      expect(await deliver(tx, id, c, day())).toMatchObject({ status: "failed", error });
      expect(c.got.map((m) => m.route)).toEqual(Array(calls).fill("zalo"));
    }));

  it("a parent linked by a staff code (#137) is asked on Zalo, and no more once staff remove the link", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      const target = { studentId: f.an, guardianId: f.guardian };
      await setRequestContext(tx, staff("owner"));
      const made = await createStaffLinkCode(tx, target);
      if (!made.ok) throw new Error(made.error.code);
      const queued: string[] = [];
      const jobs = { sendInboundProcess: async (_tx: Tx, p: { guardianId: string }) => void queued.push(p.guardianId) };
      const write = (externalId: string, text: string) =>
        storeInboundMessage(
          A.id,
          { externalId, senderId: "fake-zalo-test", sentAt: null, content: { type: "text", text } },
          tx as unknown as Db,
          { linking: true, enabled: true, jobs },
        );
      // The code links and is never read as an absence; the next message is.
      expect(await write("test136-code", made.data.code)).toEqual({ outcome: "linked", matched: true });
      expect(queued).toEqual([]);
      expect(await write("test136-text", "Cho con xin nghỉ ạ")).toEqual({ outcome: "stored", matched: true });
      expect(queued).toEqual([f.guardian]);
      expect(await run(f, deps(tx))).toBe("asked");
      const [m] = await messages(tx, f);
      await setRequestContext(tx, staff("owner"));
      expect(await removeZaloLinks(tx, target)).toEqual({ ok: true, data: { removed: 1 } });
      const c = channels();
      expect(await deliver(tx, m.id, c, day())).toMatchObject({ status: "failed", error: "channel_not_configured" });
      expect(c.got).toEqual([]);
    }));

  it("the confirmation goes to the same Zalo user, and by SMS when Zalo refuses it", () =>
    scenario(async (tx) => {
      const f = await setup(tx);
      await tx.execute(sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source) values (${A.id}, 'zalo', 'fake-zalo-test', ${f.guardian}, 'simulator')`);
      await incoming(tx, f, { text: "Mai con nghỉ vì ốm" });
      await run(f, deps(tx));
      const [m] = await messages(tx, f);
      const c = channels({ ok: false, error: "rejected" });
      expect((await deliver(tx, m.id, c, day())).status).toBe("sent");
      expect(c.got.map((x) => [x.route, x.zaloUserId, x.buttons])).toEqual([
        ["zalo", "fake-zalo-test", undefined],
        ["sms", null, undefined],
      ]);
    }));
});
