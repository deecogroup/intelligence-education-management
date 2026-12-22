// Slice C review follow-ups (issue #450, drizzle/0137_slice_c_review_fixes.sql; architecture.md §4
// "Migrated: slice C review follow-ups (#450)"). Runs as the APP role against the seed (tenant A:
// the branch manager works at branch 1, sales at branch 2; accountant, HR and the teacher login at
// both); the rollback as the owner role. Every case rolls back. Covers:
// - #422 item 1: ending an enrolment (a refund the accountant records at once) puts the make-ups
//   booked from the end day on back to `available` (a place in a class session, a separate
//   make-up booking), keeps one booked before it, and gives the caller's context back;
// - #422 item 3: the renewal reminder's "sessions left" is app_enrolment_sessions_left's;
// - #422 item 5: a same-day move shifts the session's queued make-up reminder (not other messages),
//   a move to another day does not;
// - #364 item 1: only the owner or a branch manager sets, changes or removes a substitute; sales
//   may clear it only by making the substitute the session's teacher;
// - the rollback of 0137 and its place in the chain.
// #353 item 2 (the leave preview limited to the caller's branches) is in leave-requests.test.ts and
// #447 item 1 (a class change message about a place at another branch) in
// message-log-service.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays } from "@/features/classes/plan";
import { todayIn } from "@/lib/format/date";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0133, ROLLBACK_0133 } from "./rollback-0133";
import { ROLLBACK_0135 } from "./rollback-0135";
import { CLEAR_0136, DOWN_0136, REAPPLY_0136, ROLLBACK_0136, UP_0136 } from "./rollback-0136";
import { DOWN_0137, REAPPLY_0137, ROLLBACK_0137, UP_0137 } from "./rollback-0137";
import { REAPPLY_0138, ROLLBACK_0138 } from "./rollback-0138";
import { ROLLBACK_0139 } from "./rollback-0139";
import { SEED_TAUGHT_BEFORE } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [T1, , T3] = sc.teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const TEACHER_PROFILE = sc.teachers.find((x) => x.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;

const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? (e as { code?: string; constraint_name?: string });
    return c.constraint_name ?? c.code ?? "error";
  }
}

type Fixture = {
  creditId: string;
  enrolmentId: string;
  studentId: string;
  classId: string;
  roomId: string;
};

/**
 * As the owner of tenant A: an excused mark on a recent session at branch 1, of an active
 * enrolment of a course sold by sessions, earns a credit (app_makeup_credit_sync_marks); a second
 * class of the same course at branch 1 (the make-up class) and a room of its own.
 */
async function fixture(tx: Tx): Promise<Fixture> {
  await as(tx, ctx("owner"));
  const m = await one<{ id: string; enrolment_id: string; student_id: string; class_session_id: string; course_id: string }>(
    tx,
    sql`select a.id, ce.enrolment_id, a.student_id, a.class_session_id, e.course_id
          from attendance a
          join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
          join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
          join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
          join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
         where a.branch_id = ${B1} and e.branch_id = ${B1} and a.status = 'present' and e.status = 'active'
           and c.billing_unit = 'sessions' and ce.tag = 'regular' and cs.status <> 'cancelled'
           and cs.starts_at > ${SEED_TAUGHT_BEFORE}::timestamptz - interval '25 days' and cs.starts_at < ${SEED_TAUGHT_BEFORE}::timestamptz - interval '1 day'
           and not exists (select 1 from makeup_credit x where x.missed_class_session_id = a.class_session_id and x.student_id = a.student_id)
           and not exists (select 1 from pause p where p.enrolment_id = e.id)
           and not exists (select 1 from refund r where r.enrolment_id = e.id)
         order by cs.starts_at desc limit 1`,
  );
  expect(m, "a recent present mark at branch 1 of a course sold by sessions").toBeTruthy();
  await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
  const synced = await rows<{ credit_id: string; outcome: string }>(
    tx,
    sql`select credit_id::text, outcome from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`,
  );
  expect(synced.map((s) => s.outcome)).toEqual(["created"]);
  const room = await one<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng 0137 ${Math.random().toString(36).slice(2, 8)} (mẫu)`}, 10) returning id::text`,
  );
  const cls = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
        values (${A.id}, ${B1}, ${m.course_id}, ${`MU7-${Math.random().toString(36).slice(2, 8)}`}, 'Lớp học bù 0137 (mẫu)', current_date - 1, 12, 'open')
        returning id::text`,
  );
  return { creditId: synced[0].credit_id, enrolmentId: m.enrolment_id, studentId: m.student_id, classId: cls.id, roomId: room.id };
}

/** A session of the make-up class on the local day `day` at `time` (Asia/Ho_Chi_Minh), 90 minutes. */
const session = (tx: Tx, f: Fixture, seq: number, day: string, time: string) =>
  one<{ id: string; starts_at: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
        select ${A.id}, ${B1}, ${f.classId}, ${seq}, x.s, x.s + interval '90 minutes'
          from (select (${day}::date + ${time}::time) at time zone 'Asia/Ho_Chi_Minh' as s) x
        returning id::text, starts_at::text`,
  );
/** Books the credit into the session (the service's order: the place, then the credit). */
async function book(tx: Tx, f: Fixture, sessionId: string, day: string): Promise<string> {
  const p = await one<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag, makeup_credit_id)
        values (${A.id}, ${B1}, ${f.classId}, ${f.enrolmentId}, ${f.studentId}, ${day}, ${day}, 'makeup', ${f.creditId}) returning id::text`,
  );
  await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${sessionId}, version = version + 1 where id = ${f.creditId}`);
  return p.id;
}
const credit = (tx: Tx, id: string) =>
  one<{ status: string; session: string | null; booking: string | null }>(
    tx,
    sql`select status, scheduled_class_session_id::text as session, scheduled_room_booking_id::text as booking from makeup_credit where id = ${id}`,
  );
/** The accountant records a refund that ends the enrolment from `on` (approval switched off by the owner first). */
async function endByAccountant(tx: Tx, f: Fixture, on: string): Promise<string> {
  await as(tx, ctx("owner"));
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
  await as(tx, ctx("accountant"));
  const r = await one<{ status: string }>(
    tx,
    sql`select status from app_request_refund(${f.enrolmentId}::uuid, 0::bigint, 0::bigint, null::integer, true, ${on}::date,
          'Gia đình chuyển nhà (mẫu)', 'cash', now(), gen_random_uuid())`,
  );
  return r.status;
}
const settings = (tx: Tx) =>
  one<{ actor: string; role: string; user_id: string; branches: string }>(
    tx,
    sql`select current_setting('app.actor_type') as actor, current_setting('app.role') as role,
               current_setting('app.user_id') as user_id, current_setting('app.branch_ids') as branches`,
  );

describe("ending an enrolment releases its booked make-ups (#422 item 1)", () => {
  it("a refund the accountant records: the make-up in a class from the end day on is available again and its place removed; the caller's context is back", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const day = addDays(TODAY, 5);
      const s = await session(tx, f, 1, day, "09:00");
      const place = await book(tx, f, s.id, day);
      const status = await endByAccountant(tx, f, addDays(TODAY, 1));
      const after = await settings(tx);
      await as(tx, ctx("owner"));
      return {
        status,
        after,
        credit: await credit(tx, f.creditId),
        place: (await rows(tx, sql`select 1 from class_enrolment where id = ${place}`)).length,
        enrolment: await one<{ status: string; end_date: string }>(tx, sql`select status, end_date::text from enrolment where id = ${f.enrolmentId}`),
      };
    });
    expect(r.status).toBe("approved");
    expect(r.after).toEqual({ actor: "user", role: "accountant", user_id: user("accountant").id, branches: user("accountant").branchIds.join(",") });
    expect(r.credit).toEqual({ status: "available", session: null, booking: null });
    expect(r.place).toBe(0);
    expect(r.enrolment).toEqual({ status: "finished", end_date: TODAY });
  });

  it("a separate make-up booking from the end day on is released too", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const b = await one<{ id: string }>(
        tx,
        sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
            select ${A.id}, ${B1}, ${f.roomId}, x.s, x.s + interval '60 minutes', 'makeup', ${TEACHER_PROFILE.id}::uuid, 1
              from (select (${addDays(TODAY, 4)}::date + time '10:00') at time zone 'Asia/Ho_Chi_Minh' as s) x
            returning id::text`,
      );
      await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${b.id}, version = version + 1 where id = ${f.creditId}`);
      const before = await credit(tx, f.creditId);
      await endByAccountant(tx, f, addDays(TODAY, 2));
      await as(tx, ctx("owner"));
      return { before, after: await credit(tx, f.creditId) };
    });
    expect(r.before.status).toBe("scheduled");
    expect(r.before.booking).not.toBeNull();
    expect(r.after).toEqual({ status: "available", session: null, booking: null });
  });

  it("a make-up booked before the end day stays booked, with its place", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const day = addDays(TODAY, 3);
      const s = await session(tx, f, 1, day, "09:00");
      const place = await book(tx, f, s.id, day);
      await endByAccountant(tx, f, addDays(TODAY, 4));
      await as(tx, ctx("owner"));
      return {
        credit: await credit(tx, f.creditId),
        place: await one<{ joined_on: string; left_on: string }>(tx, sql`select joined_on::text, left_on::text from class_enrolment where id = ${place}`),
        sessionId: s.id,
      };
    });
    expect(r.credit).toEqual({ status: "scheduled", session: r.sessionId, booking: null });
    expect(r.place).toEqual({ joined_on: addDays(TODAY, 3), left_on: addDays(TODAY, 3) });
  });
});

describe("the renewal reminder's sessions left (#422 item 3)", () => {
  it("is app_enrolment_sessions_left's: an absent mark on a make-up place booked from a credit does not count", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      // A make-up two hours ago, marked absent (0132: costs nothing; the credit comes back).
      const s = await one<{ id: string; day: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
            select ${A.id}, ${B1}, ${f.classId}, 1, x.s, x.s + interval '90 minutes'
              from (select date_trunc('minute', now()) - interval '2 hours' as s) x
            returning id::text, ((starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as day`,
      );
      const place = await book(tx, f, s.id, s.day);
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                           values (${A.id}, ${B1}, ${s.id}, ${f.classId}, ${place}, ${f.studentId}, 'absent')`);
      const expected = await one<{ left: number | null; bought: number | null }>(
        tx,
        sql`select sessions_left as left, sessions_purchased as bought from app_enrolment_sessions_left(array[${f.enrolmentId}]::uuid[])`,
      );
      // 0063's count in the renderer (every present, late or absent mark of the enrolment).
      const marks = await one<{ n: number }>(
        tx,
        sql`select count(*)::int as n from attendance a join class_enrolment ce on ce.id = a.class_enrolment_id
             where ce.enrolment_id = ${f.enrolmentId} and a.status in ('present', 'late', 'absent')`,
      );
      await as(tx, SYSTEM);
      const m = await one<{ id: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, occasion)
            values (${A.id}, ${B1}, 'renewal_reminder', 'student', ${f.studentId}, 'enrolment', ${f.enrolmentId}, 't450_renewal') returning id::text`,
      );
      const v = await one<{ related_ok: boolean; sessions_left: number | null; course_name: string | null }>(
        tx,
        sql`select related_ok, sessions_left, course_name from app_message_render_values(${m.id}::uuid)`,
      );
      return { expected, marks: marks.n, v };
    });
    expect(r.expected.left).not.toBeNull();
    expect(r.v.related_ok).toBe(true);
    expect(r.v.course_name).toBeTruthy();
    expect(r.v.sessions_left).toBe(r.expected.left);
    // The old count would have charged the make-up's absent mark.
    expect(r.v.sessions_left).not.toBe(Math.max(0, r.expected.bought! - r.marks));
  });
});

describe("a same-day move shifts the make-up reminder (#422 item 5)", () => {
  it("the branch manager moves the session five hours later: the queued reminder follows, the confirmation and a sent reminder do not; the manager's context is back", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const day = addDays(TODAY, 5);
      const s = await session(tx, f, 1, day, "08:00");
      await book(tx, f, s.id, day);
      await as(tx, SYSTEM);
      const msg = (type: string, occasion: string, status = "queued") =>
        one<{ id: string }>(
          tx,
          sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, occasion, status, send_after)
              select ${A.id}, ${B1}, ${type}, 'student', ${f.studentId}, 'class_session', ${s.id}, ${occasion}, ${status}, cs.starts_at - interval '3 hours'
                from class_session cs where cs.id = ${s.id} returning id::text`,
        );
      const reminder = await msg("makeup_reminder", "");
      const confirmation = await msg("makeup_confirmation", "");
      const held = await msg("makeup_reminder", "t450_held", "held_quiet_hours");
      const sendAfter = async () =>
        Object.fromEntries(
          (
            await rows<{ id: string; at: string }>(
              tx,
              sql`select id::text, to_char(send_after at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') as at
                    from message where id in (${reminder.id}, ${confirmation.id}, ${held.id})`,
            )
          ).map((x) => [x.id, x.at]),
        );
      const before = await sendAfter();
      const bm = ctx("branch_manager");
      await as(tx, bm);
      await tx.execute(sql`update class_session set starts_at = starts_at + interval '5 hours', ends_at = ends_at + interval '5 hours', version = version + 1 where id = ${s.id}`);
      const back = await settings(tx);
      await as(tx, SYSTEM);
      const sameDay = await sendAfter();
      // Another day: the make-up is unbooked (0132) and the reminder is not moved.
      await as(tx, bm);
      await tx.execute(sql`update class_session set starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day', version = version + 1 where id = ${s.id}`);
      await as(tx, SYSTEM);
      const otherDay = await sendAfter();
      const c = await credit(tx, f.creditId);
      return { ids: { reminder: reminder.id, confirmation: confirmation.id, held: held.id }, before, sameDay, otherDay, back, credit: c.status };
    });
    const { ids } = r;
    expect(r.before[ids.reminder]).toBe(`${addDays(TODAY, 5)} 05:00`);
    expect(r.sameDay[ids.reminder]).toBe(`${addDays(TODAY, 5)} 10:00`);
    expect(r.sameDay[ids.confirmation]).toBe(r.before[ids.confirmation]);
    expect(r.sameDay[ids.held]).toBe(r.before[ids.held]);
    expect(r.back).toEqual({ actor: "user", role: "branch_manager", user_id: user("branch_manager").id, branches: B1 });
    expect(r.otherDay[ids.reminder]).toBe(`${addDays(TODAY, 5)} 10:00`);
    expect(r.credit).toBe("available");
  });
});

describe("the substitute is the owner's and branch managers' (#364 item 1)", () => {
  /** Teacher 3's latest scheduled session at branch 2 without a substitute (sales plan branch 2). */
  const S3 = sc.sessions
    .filter((s) => s.branchId === B2 && s.teacherId === T3.id && s.status === "scheduled" && !s.substituteTeacherId)
    .reduce((a, b) => (b.startsAt > a.startsAt ? b : a));
  const setSub = (id: string, teacherId: string | null) =>
    sql`update class_session set substitute_teacher_id = ${teacherId}::uuid, version = version + 1 where id = ${id}`;

  it("sales cannot set, change or remove it; they may clear it by making the substitute the teacher; the owner and a branch-2 manager may", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await as(tx, ctx("sales"));
      const salesSet = await attempt(tx, setSub(S3.id, T1.id));
      await as(tx, ctx("branch_manager", [B2]));
      const bmSet = await attempt(tx, setSub(S3.id, T1.id));
      await as(tx, ctx("sales"));
      const salesChange = await attempt(tx, setSub(S3.id, T3.id));
      const salesRemove = await attempt(tx, setSub(S3.id, null));
      // Other columns of a covered session stay the planners' (a move keeps the substitute).
      const salesMove = await attempt(tx, sql`update class_session set ends_at = ends_at + interval '5 minutes', version = version + 1 where id = ${S3.id}`);
      // The substitute becomes the teacher: the substitute is cleared in the same update.
      const salesTakeOver = await attempt(
        tx,
        sql`update class_session set teacher_id = ${T1.id}::uuid, substitute_teacher_id = null, version = version + 1 where id = ${S3.id}`,
      );
      await as(tx, ctx("owner"));
      const ownerSet = await attempt(tx, setSub(S3.id, T3.id));
      const ownerRemove = await attempt(tx, setSub(S3.id, null));
      return { salesSet, bmSet, salesChange, salesRemove, salesMove, salesTakeOver, ownerSet, ownerRemove };
    });
    expect(r).toEqual({
      salesSet: "class_session_substitute_role",
      bmSet: "ok",
      salesChange: "class_session_substitute_role",
      salesRemove: "class_session_substitute_role",
      salesMove: "ok",
      salesTakeOver: "ok",
      ownerSet: "ok",
      ownerRemove: "ok",
    });
  });

  it("sales cannot add a session that already has a substitute", async () => {
    const r = await inRollback(ctx("sales"), (tx) =>
      attempt(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, substitute_teacher_id)
            select tenant_id, branch_id, class_id, 999, starts_at + interval '400 days', ends_at + interval '400 days', teacher_id, ${T1.id}::uuid
              from class_session where id = ${S3.id}`,
      ),
    );
    expect(r).toBe("class_session_substitute_role");
  });
});

describe("the caller's context survives a failure inside the definers that borrow the system one (#450 item 3)", () => {
  // Both take the system actor with set_config(..., true) and put the caller's values back at the end.
  // A failure in between must not leave the system context to the caller: the change is transaction-local,
  // so rolling the failed statement back (a savepoint, as every service write has) restores it.
  /** Runs `fn` in a savepoint that must fail; returns the error text. */
  async function failing(tx: Tx, fn: () => Promise<unknown>): Promise<string> {
    try {
      await tx.transaction(async (sp) => {
        void sp;
        await fn();
      });
    } catch (e) {
      const c = (e as { cause?: { message?: string; where?: string } }).cause;
      // The message and the PL/pgSQL call stack: the stack names the function that failed.
      return `${c?.message ?? (e as Error).message}\n${c?.where ?? ""}`;
    }
    throw new Error("expected the statement to fail");
  }

  it("app_enrolment_end: a failure while the credits are released (version overflow) leaves the accountant's context in place", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const day = addDays(TODAY, 5);
      const s = await session(tx, f, 1, day, "09:00");
      await book(tx, f, s.id, day);
      // The release adds 1 to the credit's version: at the integer maximum it overflows after the context was switched.
      await tx.execute(sql`update makeup_credit set version = 2147483647 where id = ${f.creditId}`);
      await as(tx, ctx("owner"));
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await as(tx, ctx("accountant"));
      const before = await settings(tx);
      const error = await failing(tx, () =>
        tx.execute(sql`select status from app_request_refund(${f.enrolmentId}::uuid, 0::bigint, 0::bigint, null::integer, true, ${addDays(TODAY, 1)}::date,
          'Gia đình chuyển nhà (mẫu)', 'cash', now(), gen_random_uuid())`),
      );
      return { before, error, after: await settings(tx) };
    });
    expect(r.error).toMatch(/out of range/);
    expect(r.error).toMatch(/function app_enrolment_end\b/);
    expect(r.before).toEqual({ actor: "user", role: "accountant", user_id: user("accountant").id, branches: user("accountant").branchIds.join(",") });
    expect(r.after).toEqual(r.before);
  });

  it("class_session_makeup_reminder_shift: a failure while the reminder is shifted (time out of range) leaves the branch manager's context in place", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const day = addDays(TODAY, 5);
      const s = await session(tx, f, 1, day, "08:00");
      await book(tx, f, s.id, day);
      await as(tx, SYSTEM);
      // A queued reminder at the end of time: adding the five hours of the move overflows after the context was switched.
      await tx.execute(
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, occasion, status, send_after)
            values (${A.id}, ${B1}, 'makeup_reminder', 'student', ${f.studentId}, 'class_session', ${s.id}, '', 'queued', '294276-12-31 22:00:00+00')`,
      );
      await as(tx, ctx("branch_manager"));
      const before = await settings(tx);
      const error = await failing(tx, () =>
        tx.execute(sql`update class_session set starts_at = starts_at + interval '5 hours', ends_at = ends_at + interval '5 hours', version = version + 1 where id = ${s.id}`),
      );
      return { before, error, after: await settings(tx) };
    });
    expect(r.error).toMatch(/out of range/);
    expect(r.error).toMatch(/function class_session_makeup_reminder_shift\b/);
    expect(r.before).toEqual({ actor: "user", role: "branch_manager", user_id: user("branch_manager").id, branches: B1 });
    expect(r.after).toEqual(r.before);
  });
});

describe("rollback of 0137 (drizzle/down/0137_slice_c_review_fixes.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  /** The body between `AS $$` and `$$;` of `CREATE [OR REPLACE] FUNCTION name(` in a migration file. */
  const body = (file: string, name: string) => {
    const text = readFileSync(path.join(DIR, file), "utf8");
    const at = text.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION ${name}\\(`));
    const start = text.indexOf("$$", at) + 2;
    return text.slice(start, text.indexOf("$$;", start));
  };
  const FUNCTIONS = ["app_enrolment_end", "app_message_render_values", "class_session_guard", "app_leave_request_sessions"] as const;
  const PREVIOUS: Record<(typeof FUNCTIONS)[number], string> = {
    app_enrolment_end: body("0050_refunds_transfers_pauses.sql", "app_enrolment_end"),
    app_message_render_values: body("0136_payment_reminders.sql", "app_message_render_values"),
    class_session_guard: body("0015_schedule_chain.sql", "class_session_guard"),
    app_leave_request_sessions: body("0106_leave_requests.sql", "app_leave_request_sessions"),
  };
  const CURRENT = Object.fromEntries(FUNCTIONS.map((f) => [f, body("0137_slice_c_review_fixes.sql", f)])) as Record<(typeof FUNCTIONS)[number], string>;
  type State = { sources: Record<string, string>; trigger: boolean; shift: boolean; grants: string };
  const state = async (tx: postgres.TransactionSql): Promise<State> => {
    const src = await tx<{ name: string; src: string }[]>`select proname as name, prosrc as src from pg_proc
                                                           where proname = any(${FUNCTIONS as unknown as string[]}) and pronamespace = 'public'::regnamespace`;
    const [x] = await tx<{ trigger: boolean; shift: boolean; grants: string }[]>`
      select exists (select 1 from pg_trigger where tgname = 'class_session_makeup_reminder_shift') as trigger,
             exists (select 1 from pg_proc where proname = 'class_session_makeup_reminder_shift') as shift,
             (select string_agg(p.proname || ':' || has_function_privilege('iem_app', p.oid, 'EXECUTE'), ',' order by p.proname)
                from pg_proc p where p.proname = any(${FUNCTIONS as unknown as string[]}) and p.pronamespace = 'public'::regnamespace) as grants`;
    return { sources: Object.fromEntries(src.map((s) => [s.name, s.src])), ...x };
  };
  const GRANTS = "app_enrolment_end:false,app_leave_request_sessions:true,app_message_render_values:true,class_session_guard:false";

  it("restores the four previous bodies verbatim, drops the trigger, keeps the grants, and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      // 0139 (#128, idx 108) is newer and replaces app_message_render_values again: rolled back
      // first (it restores 0137's body), as db:rollback would.
      await tx.unsafe(ROLLBACK_0139);
      const before = await state(tx);
      await tx.unsafe(DOWN_0137);
      const down = await state(tx);
      await tx.unsafe(UP_0137);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ sources: CURRENT, trigger: true, shift: true, grants: GRANTS });
    expect(out.down).toEqual({ sources: PREVIOUS, trigger: false, shift: false, grants: GRANTS });
    expect(out.up).toEqual(out.before);
  });

  it("is chained newest first: ROLLBACK_0136 runs ROLLBACK_0137 first and REAPPLY_0136 re-applies it last", async () => {
    // 0138 (#112, idx 107) is newer: ROLLBACK_0137 runs it first and REAPPLY_0137 re-applies it last.
    expect(ROLLBACK_0137).toBe(`${ROLLBACK_0138}\n${DOWN_0137}`);
    expect(REAPPLY_0137).toBe(`${UP_0137}\n${REAPPLY_0138}`);
    expect(ROLLBACK_0136).toBe(`${ROLLBACK_0137}\n${CLEAR_0136}\n${DOWN_0136}`);
    expect(REAPPLY_0136).toBe(`${UP_0136}\n${REAPPLY_0137}`);
    // Older chains reach 0137 once, only through 0136 (0135's included).
    expect(ROLLBACK_0135.split(DOWN_0137).length).toBe(2);
    expect(ROLLBACK_0135.split(ROLLBACK_0136).length).toBe(2);
    expect(ROLLBACK_0133.split(DOWN_0137).length).toBe(2);
    expect(REAPPLY_0133.split(UP_0137).length).toBe(2);
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0133);
      const at0132 = await state(tx);
      await tx.unsafe(REAPPLY_0133);
      return { before, at0132, after: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0132.trigger).toBe(false);
    expect(out.at0132.sources.class_session_guard).toBe(PREVIOUS.class_session_guard);
    expect(out.after).toEqual(out.before);
  });
});
