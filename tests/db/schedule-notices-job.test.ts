// The schedule.notices job (issue #139, src/jobs/schedule-notices.ts): a real change in the log ->
// a notice -> one schedule_change message per affected student plus its delivery job, in one
// transaction; undo cancels, a later notice supersedes, paused and departed students are left out,
// sessions beyond the horizon are not messaged, the flag off does nothing. The rules themselves
// (items, windows) are tested in schedule-notices.test.ts; here the job is the subject.
// Everything runs inside rolled-back transactions (nothing is committed, so nothing to clean up).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { collectScheduleNotices, scheduleNoticesTenant, scheduleNoticesTenants } from "@/jobs/schedule-notices";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { keepClassSessionsAhead } from "./session-time";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, one student
const C3 = sc.classes.find((c) => c.code === "LT-T")!; // branch 2, three places (one left in November)
const placesOf = (classId: string) => sc.classEnrolments.filter((ce) => ce.classId === classId);
const S1 = placesOf(C1.id)[0];
const [S3a, S3b] = placesOf(C3.id).filter((ce) => ce.leftOn === null);
const S3left = placesOf(C3.id).find((ce) => ce.leftOn !== null)!;

const seeded = (role: StaffRole): RequestContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};
const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) };

let app: { db: Db; close: () => Promise<void> };
let own: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  own = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await own?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const minutesLater = (m: number) => new Date(Date.now() + m * 60_000);

/** A job sender that records instead of writing a pg-boss job. */
function recorder() {
  const sent: DeliverPayload[] = [];
  const jobs: JobSender = {
    async sendDeliver(_tx, payload) {
      sent.push(payload);
    },
  };
  return { jobs, sent };
}
/** The job's step as the system actor, `minutes` after now (changes of the transaction are stamped now()). */
async function runJob(tx: Tx, jobs: JobSender, minutes = 11) {
  await as(tx, system);
  return collectScheduleNotices(tx, system, jobs, minutesLater(minutes));
}

type Sess = { id: string; class_id: string; branch_id: string; starts_at: string; ends_at: string; room_id: string | null; teacher_id: string | null };
async function upcoming(tx: Tx, classId: string): Promise<Sess[]> {
  await keepClassSessionsAhead(tx, classId, 1); // the seed's sessions run out as the calendar moves on
  return rows<Sess>(
    tx,
    sql`select id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text
          from class_session where class_id = ${classId} and status = 'scheduled' and starts_at > now() + interval '1 day' order by starts_at`,
  );
}
async function move(tx: Tx, s: Sess, hours: number): Promise<string> {
  const [m] = await rows<{ starts_at: string; ends_at: string; prev_start: string; prev_end: string }>(
    tx,
    sql`with prev as (select starts_at, ends_at from class_session where id = ${s.id})
        update class_session cs set status = 'moved', starts_at = cs.starts_at + make_interval(hours => ${hours}::int),
               ends_at = cs.ends_at + make_interval(hours => ${hours}::int), version = version + 1
          from prev where cs.id = ${s.id}
        returning cs.starts_at::text, cs.ends_at::text, prev.starts_at::text as prev_start, prev.ends_at::text as prev_end`,
  );
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at,
          previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'moved', ${m.prev_start}::timestamptz, ${m.prev_end}::timestamptz,
          ${s.room_id}::uuid, ${s.teacher_id}::uuid, ${m.starts_at}::timestamptz, ${m.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid)
        returning id::text`,
  );
  return r.id;
}
async function cancel(tx: Tx, s: Sess): Promise<string> {
  await tx.execute(sql`update class_session set status = 'cancelled', version = version + 1 where id = ${s.id}`);
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at,
          previous_room_id, previous_teacher_id, reason_code)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'cancelled', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz,
          ${s.room_id}::uuid, ${s.teacher_id}::uuid, 'center_closed')
        returning id::text`,
  );
  return r.id;
}
/** Owner role only (the log is append-only for the app). */
const backdate = (tx: Tx, changeId: string, minutes: number) =>
  tx.execute(sql`update schedule_change set changed_at = now() - make_interval(mins => ${minutes}::int) where id = ${changeId}`);
const current = async (tx: Tx, id: string) =>
  (await rows<Sess>(tx, sql`select id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text from class_session where id = ${id}`))[0];

type Msg = { id: string; student_id: string; status: string; message_type: string; recipient_kind: string; related_type: string; related_id: string; branch_id: string };
const messagesOf = (tx: Tx, studentId?: string) =>
  rows<Msg>(
    tx,
    sql`select m.id::text, m.student_id::text, m.status, m.message_type, m.recipient_kind, m.related_type, m.related_id::text, m.branch_id::text
          from message m join schedule_notice n on n.id = m.related_id
         where m.message_type = 'schedule_change' ${studentId ? sql`and m.student_id = ${studentId}` : sql``} order by n.formed_at, m.id`,
  );
type Values = { related_ok: boolean; cancelled: boolean; change_kind: string | null; change_count: number | null; room_name: string | null };
const valuesOf = async (tx: Tx, id: string) =>
  (await rows<Values>(tx, sql`select related_ok, cancelled, change_kind, change_count, room_name from app_message_render_values(${id}::uuid)`))[0];

describe("schedule.notices job (#139)", () => {
  it("a real move and cancel become one notice, one message for the student and one delivery job", async () => {
    const { jobs, sent } = recorder();
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1, s2] = await upcoming(tx, C1.id);
      await move(tx, s1, 2);
      await cancel(tx, s2);
      const early = await runJob(tx, jobs, 5); // window still open
      const totals = await runJob(tx, jobs, 11);
      const msgs = await messagesOf(tx);
      const [notice] = await rows<{ id: string; branch_id: string; changes: number }>(
        tx,
        sql`select n.id::text, n.branch_id::text, (select count(*)::int from schedule_notice_change c where c.notice_id = n.id) as changes
              from schedule_notice n where n.id = ${msgs[0].related_id}`,
      );
      const again = await runJob(tx, jobs, 12);
      return { early, totals, msgs, notice, again, values: await valuesOf(tx, msgs[0].id) };
    });
    expect(r.early).toEqual({ notices: 0, messages: 0 });
    expect(r.totals).toEqual({ notices: 1, messages: 1 });
    expect(r.msgs).toHaveLength(1);
    expect(r.msgs[0]).toMatchObject({
      student_id: S1.studentId,
      status: "queued",
      recipient_kind: "student",
      related_type: "schedule_notice",
      branch_id: B1,
    });
    expect(r.notice).toMatchObject({ id: r.msgs[0].related_id, branch_id: B1, changes: 2 });
    expect(sent).toEqual([{ tenantId: A.id, messageId: r.msgs[0].id }]);
    expect(r.values).toMatchObject({ related_ok: true, cancelled: false, change_kind: "moved", change_count: 2 });
    expect(r.again).toEqual({ notices: 0, messages: 0 }); // gathered once, no second message
  });

  it("undoing the change after the message was filed cancels it; nothing new is sent", async () => {
    const { jobs, sent } = recorder();
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [s1] = await upcoming(tx, C1.id);
        const there = await move(tx, s1, 2);
        await backdate(tx, there, 60);
        const first = await runJob(tx, jobs);
        const [m1] = await messagesOf(tx);
        await as(tx, seeded("branch_manager"));
        const back = await move(tx, await current(tx, s1.id), -2);
        await backdate(tx, back, 40);
        const second = await runJob(tx, jobs);
        return { first, second, m1, after: await valuesOf(tx, m1.id), count: (await messagesOf(tx)).length };
      },
      own.db,
    );
    expect(r.first.messages).toBe(1);
    expect(r.second).toEqual({ notices: 0, messages: 0 }); // the undo is gathered, but nobody has anything to be told
    expect(r.after.cancelled).toBe(true);
    expect(r.count).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("a later notice supersedes an unsent earlier one: two messages, the first cancelled, the second carries both", async () => {
    const { jobs } = recorder();
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [s1] = await upcoming(tx, C1.id);
        const first = await move(tx, s1, 2);
        await backdate(tx, first, 30);
        await runJob(tx, jobs);
        await as(tx, seeded("branch_manager"));
        await move(tx, await current(tx, s1.id), 1);
        await runJob(tx, jobs);
        const [m1, m2] = await messagesOf(tx, S1.studentId);
        return { n: (await messagesOf(tx)).length, v1: await valuesOf(tx, m1.id), v2: await valuesOf(tx, m2.id) };
      },
      own.db,
    );
    expect(r.n).toBe(2);
    expect(r.v1.cancelled).toBe(true);
    expect(r.v2).toMatchObject({ cancelled: false, change_kind: "moved", change_count: 1 });
  });

  it("messages only students on the roster that day: not one who left, not one paused", async () => {
    const { jobs, sent } = recorder();
    const r = await inRollback(seeded("owner"), async (tx) => {
      const [s] = await upcoming(tx, C3.id);
      const [{ d }] = await rows<{ d: string }>(tx, sql`select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as d from class_session where id = ${s.id}`);
      await tx.execute(
        sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
            values (${A.id}, ${B2}, ${S3a.enrolmentId}, ${d}::date, ${d}::date + 7, 'Gia đình đi xa (mẫu)')`,
      );
      await as(tx, seeded("sales")); // sales of branch 2 plan schedules (defaults row 41)
      await move(tx, s, 2);
      const totals = await runJob(tx, jobs);
      return { totals, students: (await messagesOf(tx)).map((m) => m.student_id) };
    });
    expect(r.students).toContain(S3b.studentId);
    expect(r.students).not.toContain(S3a.studentId);
    expect(r.students).not.toContain(S3left.studentId);
    expect(sent).toHaveLength(r.students.length);
  });

  it("does not message about a session more than 60 days ahead", async () => {
    const { jobs, sent } = recorder();
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1] = await upcoming(tx, C1.id);
      const start = new Date(Date.now() + 70 * 86400_000).toISOString();
      const end = new Date(Date.now() + 70 * 86400_000 + 5400_000).toISOString();
      const [n] = await rows<Sess>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
            select ${A.id}, ${s1.branch_id}, ${s1.class_id}, max(sequence_no) + 1, ${start}::timestamptz, ${end}::timestamptz, ${s1.room_id}::uuid, ${s1.teacher_id}::uuid
              from class_session where class_id = ${s1.class_id}
            returning id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text`,
      );
      await tx.execute(
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id)
            values (${A.id}, ${n.branch_id}, ${n.class_id}, ${n.id}, 'added', ${n.starts_at}::timestamptz, ${n.ends_at}::timestamptz, ${n.room_id}::uuid, ${n.teacher_id}::uuid)`,
      );
      return { totals: await runJob(tx, jobs), msgs: await messagesOf(tx) };
    });
    expect(r.totals.messages).toBe(0);
    expect(r.msgs).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("per tenant: the flag off does nothing at all; on, it files the messages in the tenant's own transaction", async () => {
    const { jobs, sent } = recorder();
    // A Db whose transaction is always rolled back, so the job's own transaction commits nothing.
    const rolledBack = {
      transaction: async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> => {
        let out: T | undefined;
        await app.db
          .transaction(async (tx) => {
            out = await fn(tx);
            throw new Rollback();
          })
          .catch((e) => {
            if (!(e instanceof Rollback)) throw e;
          });
        return out as T;
      },
    } as unknown as Db;
    // The change must exist inside that same transaction, so seed it through a wrapper that runs it first.
    let seededChange = false;
    const seeding = {
      transaction: async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
        (rolledBack as unknown as { transaction: typeof rolledBack.transaction }).transaction(async (tx: Tx) => {
          if (!seededChange) {
            await setRequestContext(tx, seeded("branch_manager"));
            const [s1] = await upcoming(tx, C1.id);
            await move(tx, s1, 2);
            seededChange = true;
          }
          return fn(tx);
        }),
    } as unknown as Db;

    const off = await scheduleNoticesTenant(A.id, { jobs, db: seeding, enabled: false, at: minutesLater(11) });
    expect(off).toEqual({ notices: 0, messages: 0 });
    expect(seededChange).toBe(false); // not even a transaction opened
    const on = await scheduleNoticesTenant(A.id, { jobs, db: seeding, enabled: true, at: minutesLater(11) });
    expect(on).toEqual({ notices: 1, messages: 1 });
    expect(sent).toHaveLength(1);
  });

  it("one failing tenant does not stop the others; the flag off skips them all", async () => {
    const errors: string[] = [];
    const calls: string[] = [];
    const one = async (id: string) => {
      calls.push(id);
      if (id === "bad") throw new RangeError("x");
      return { notices: 1, messages: 2 };
    };
    expect(await scheduleNoticesTenants(["t1", "bad", "t2"], (id, name) => errors.push(`${id}:${name}`), one, true)).toEqual({ notices: 2, messages: 4 });
    expect(errors).toEqual(["bad:RangeError"]);
    expect(calls).toEqual(["t1", "bad", "t2"]);
    calls.length = 0;
    expect(await scheduleNoticesTenants(["t1"], () => {}, one, false)).toEqual({ notices: 0, messages: 0 });
    expect(calls).toEqual([]);
  });
});
