// The homework reminder job and its worker branch (issue #129, ADR 0011 §3i): the job files one
// student request per student and due date (occasion from the database, no params, no send time),
// the worker lists every exercise due that day in ONE text read again at pickup (never stored, never
// another student's), and the off switch files nothing. Rolled-back transactions as the APP role.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { homeworkRemindersTenant } from "@/jobs/homework-reminders";
import { todayIn } from "@/lib/format/date";
import { createFakeQueueChannel, type QueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const owner = (): RequestContext => ({ tenantId: A.id, userId: A.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: A.branches.map((b) => b.id) });
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1))!;
const TEACHER = A.records.schedule.teachers.find((t) => t.branchIds.includes(B1))!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const TOMORROW = day(1);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});
class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(owner(), async (tx) => {
    out = await fn(tx);
    throw new Rollback();
  }, app.db).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: Q) => (await rows<T>(tx, q))[0];
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) });
const jobs = { sendDeliver: async () => {} } as unknown as JobSender;

let seq = 0;
/**
 * As the owner: a class with one taught session and two exercises due tomorrow, a student with a
 * regular place and a guardian who consented, and the send time moved to 00:00 so the job is due
 * whatever time the test runs.
 */
async function fixture(tx: Tx) {
  await as(tx, owner());
  const code = `HWW-${++seq}-${Date.now().toString(36)}`;
  const c = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${STARTERS.id}, ${code}, 'Lớp mẫu bài tập', ${TEACHER.id}, ${day(-20)}::date, 12, 'open') returning id`,
  );
  const s = await one<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
        values (${A.id}, ${B1}, ${c.id}, 1, now() - interval '60 minutes', now() - interval '5 minutes', ${TEACHER.id}, 'taught') returning id`,
  );
  const r = await one<{ id: string }>(
    tx,
    sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic) values (${A.id}, ${B1}, ${s.id}, ${c.id}, 'Chủ đề thử (mẫu)') returning id`,
  );
  for (const [i, title] of ["Unit 3 (mẫu)", "Unit 4 (mẫu)"].entries()) {
    await tx.execute(sql`insert into exercise (tenant_id, branch_id, class_session_id, lesson_report_id, title, sort_order, due_date)
                         values (${A.id}, ${B1}, ${s.id}, ${r.id}, ${title}, ${i + 1}, ${TOMORROW}::date)`);
  }
  const st = await one<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name, status) values (${A.id}, ${B1}, ${code}, 'Học Viên Nhắc Bài (Mẫu)', 'enrolled') returning id`,
  );
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B1}, ${st.id}, ${STARTERS.id}, ${day(-20)}::date) returning id`,
  );
  await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
                       values (${A.id}, ${B1}, ${c.id}, ${e.id}, ${st.id}, ${day(-20)}::date)`);
  const g = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh thử (mẫu)', ${`0100${String(200000 + seq).slice(-6)}`}) returning id`,
  );
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${A.id}, ${st.id}, ${g.id}, 'other', true)`);
  await tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
                       values (${A.id}, ${st.id}, 'messages', 'granted', 'staff', 'test-129', ${owner().userId})`);
  await tx.execute(sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by) values (${A.id}, 'homework_reminder', 'automatic', true, ${owner().userId})
                       on conflict (tenant_id, message_type) do update set sending_mode = 'automatic', enabled = true, updated_by = excluded.updated_by`);
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'messaging.homework_reminder_minute', '0'::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
  return { studentId: st.id };
}

function deps(tx: Tx, channel: QueueChannel): DeliverDeps {
  return {
    channels: [channel],
    jobs,
    now: () => new Date(`${day(2)}T03:00:00Z`), // outside quiet hours, after any send_after
    rootDomain: () => "example.test",
    db: tx as unknown as Db,
  };
}

describe("homework.reminders job and worker (#129)", () => {
  it("files one student request for two exercises due the same day, with no params; the text lists both", async () => {
    const r = await inRollback(async (tx) => {
      const f = await fixture(tx);
      const first = await homeworkRemindersTenant(A.id, { jobs, db: tx as unknown as Db });
      const second = await homeworkRemindersTenant(A.id, { jobs, db: tx as unknown as Db });
      await as(tx, system());
      const m = await rows<{ id: string; occasion: string; recipient_kind: string; params: unknown; send_after: string }>(
        tx,
        sql`select id, occasion, recipient_kind, params, send_after from message where student_id = ${f.studentId} and message_type = 'homework_reminder'`,
      );
      const ch = createFakeQueueChannel("zalo");
      const texts: string[] = [];
      const spy: QueueChannel = { ...ch, send: async (x) => (texts.push(x.text), ch.send(x)) };
      // The student request is forwarded to the guardian (ADR 0011 §3a); the guardian's copy is sent.
      const forwarded = await deliverMessage({ tenantId: A.id, messageId: m[0].id }, deps(tx, spy));
      const [copy] = await rows<{ id: string }>(tx, sql`select id from message where student_id = ${f.studentId} and message_type = 'homework_reminder' and recipient_kind = 'guardian'`);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: copy.id }, deps(tx, spy));
      const [row] = await rows<{ status: string; params: unknown }>(tx, sql`select status, params from message where id = ${copy.id}`);
      return { first, second, m, forwarded, outcome, row, texts };
    });
    expect(r.first.filed).toBeGreaterThanOrEqual(1);
    expect(r.second.filed).toBe(0);
    expect(r.m).toHaveLength(1);
    expect(r.m[0]).toMatchObject({ occasion: `due_${TOMORROW.replaceAll("-", "")}`, recipient_kind: "student", params: {} });
    expect(r.forwarded).toBe("forwarded");
    expect(r.outcome).toBe("sent");
    expect(r.row).toEqual({ status: "sent", params: {} });
    expect(r.texts).toHaveLength(1);
    expect(r.texts[0]).toContain("Bài tập: Unit 3 (mẫu), Unit 4 (mẫu).");
    expect(r.texts[0]).toContain("lớp Lớp mẫu bài tập");
  });

  it("files nothing when the homework reminder type is switched off (AC3)", async () => {
    const r = await inRollback(async (tx) => {
      const f = await fixture(tx);
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by) values (${A.id}, 'homework_reminder', false, ${owner().userId})
                           on conflict (tenant_id, message_type) do update set enabled = false, updated_by = excluded.updated_by`);
      const total = await homeworkRemindersTenant(A.id, { jobs, db: tx as unknown as Db });
      await as(tx, system());
      const m = await rows<{ id: string }>(tx, sql`select id from message where student_id = ${f.studentId} and message_type = 'homework_reminder'`);
      return { total, m };
    });
    expect(r.total).toEqual({ due: 0, filed: 0 });
    expect(r.m).toEqual([]);
  });
});
