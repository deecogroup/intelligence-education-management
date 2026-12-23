// Make-up scheduling (issue #126, drizzle/0132_makeup_scheduling.sql; architecture.md §4
// "Migrated: make-up scheduling (#126)"). Runs as the APP role against the seed (tenant A: the
// branch manager works at branch 1, sales at branch 2, accountant, HR and the teacher at both; the
// teacher login is teacher 1). Every case rolls back. Covers the database half of the story:
// - a make-up place names the credit it spends (same enrolment and student, credit available or
//   booked, never changed afterwards);
// - app_makeup_credit_sync_places: who may call it; present or late -> used, absent or excused ->
//   available, a corrected mark finds the credit again, a credit rebooked elsewhere refuses;
// - separate make-up sessions: booking a credit into a room booking (booked, for a make-up, with a
//   teacher), app_makeup_booking_roster and app_makeup_booking_mark by role;
// - the release triggers (session cancelled, moved to another day, deleted; booking cancelled; a
//   booking's purpose is kept while it holds make-ups);
// - sessions used: the make-up place's own mark no longer counts, the used credit does (sessions
//   left and earned tuition), absent on a make-up costs nothing, a booked make-up counts once used;
// - used -> available only through the definers;
// - the rollback of 0132 and its place in the chain.
// The schedule dialog (listing, capacity, clashes, messages) is TypeScript and is tested with the
// #126 service.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TAUGHT_BEFORE, SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { moveSessionToNow } from "./session-time";
import { CLEAR_0125, DOWN_0125, REAPPLY_0125, ROLLBACK_0125, UP_0125 } from "./rollback-0125";
import { DOWN_0129, REAPPLY_0129, ROLLBACK_0129, UP_0129 } from "./rollback-0129";
import { DOWN_0130, REAPPLY_0130, ROLLBACK_0130, UP_0130 } from "./rollback-0130";
import { CLEAR_0132, DOWN_0132, REAPPLY_0132, ROLLBACK_0132, UP_0132 } from "./rollback-0132";
import { DOWN_0133, REAPPLY_0133, ROLLBACK_0133, UP_0133 } from "./rollback-0133";
import { DOWN_0136, UP_0136 } from "./rollback-0136";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const TEACHER_PROFILE = sc.teachers.find((x) => x.appUserId === user("teacher").id)!;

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
type Failure = { code?: string; constraint?: string; message?: string };
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<"ok" | Failure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string; message?: string } }).cause ?? (e as Failure);
    return { code: c.code, constraint: (c as { constraint_name?: string }).constraint_name, message: c.message };
  }
}
const failed = (f: "ok" | Failure): string => (f === "ok" ? "ok" : (f.constraint ?? f.code ?? "error"));

type Fixture = {
  creditId: string;
  enrolmentId: string;
  studentId: string;
  courseId: string;
  missedSessionId: string;
  classId: string;
  /** A session of the make-up class that started two hours ago (markable now). */
  nowSession: { id: string; day: string };
  /** A later session of the make-up class, in five days. */
  laterSession: { id: string; day: string };
  roomId: string;
};

/**
 * As the owner of tenant A: an excused mark on a recent session at branch 1 earns a credit
 * (app_makeup_credit_sync_marks), and a second class of the same course at branch 1 (the make-up
 * class) gets two sessions: one that started two hours ago and one in five days.
 */
async function fixture(tx: Tx): Promise<Fixture> {
  await as(tx, ctx("owner"));
  const m = await one<{ id: string; enrolment_id: string; student_id: string; class_session_id: string; course_id: string }>(
    tx,
    sql`select a.id, ce.enrolment_id, a.student_id, a.class_session_id, e.course_id
          from attendance a
          join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
          join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
          join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
         where a.branch_id = ${B1} and e.branch_id = ${B1} and a.status = 'present' and e.status = 'active'
           and ce.tag = 'regular' and cs.status <> 'cancelled'
           and cs.starts_at > ${SEED_TAUGHT_BEFORE}::timestamptz - interval '25 days' and cs.starts_at < ${SEED_TAUGHT_BEFORE}::timestamptz - interval '1 day'
           and not exists (select 1 from makeup_credit x where x.missed_class_session_id = a.class_session_id and x.student_id = a.student_id)
           and not exists (select 1 from pause p where p.enrolment_id = e.id)
         order by cs.starts_at desc limit 1`,
  );
  // The seeded session is from the seed's fixed month: it moves to two days ago (inside this transaction) so the
  // credit's expiry (session date + makeup.credit_valid_days) is always in the future, whatever the date of the run.
  await moveSessionToNow(tx, m.class_session_id, "-2 days");
  await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
  const synced = await rows<{ credit_id: string; outcome: string }>(
    tx,
    sql`select credit_id::text, outcome from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`,
  );
  expect(synced.map((s) => s.outcome)).toEqual(["created"]);
  // A room of its own (rolled back with the transaction): no seeded class session or booking can ever
  // overlap the bookings below, whatever the wall-clock time of the run.
  const room = await one<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng học bù ${Math.random().toString(36).slice(2, 8)} (mẫu)`}, 10) returning id::text`,
  );
  const cls = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
        values (${A.id}, ${B1}, ${m.course_id}, ${`MU-${Math.random().toString(36).slice(2, 8)}`}, 'Lớp học bù (mẫu)', current_date - 1, 12, 'open')
        returning id::text`,
  );
  const ses = async (seq: number, startsAt: ReturnType<typeof sql>) =>
    one<{ id: string; day: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
          select ${A.id}, ${B1}, ${cls.id}, ${seq}, x.s, x.s + interval '90 minutes' from (select ${startsAt} as s) x
          returning id::text, ((starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as day`,
    );
  const nowSession = await ses(1, sql`date_trunc('minute', now()) - interval '2 hours'`);
  const laterSession = await ses(2, sql`date_trunc('minute', now()) + interval '5 days'`);
  return {
    creditId: synced[0].credit_id,
    enrolmentId: m.enrolment_id,
    studentId: m.student_id,
    courseId: m.course_id,
    missedSessionId: m.class_session_id,
    classId: cls.id,
    nowSession,
    laterSession,
    roomId: room.id,
  };
}
/** A make-up place for the credit on the session's day (as the current context). */
const placeSql = (f: Fixture, day: string, creditId: string | null = f.creditId) =>
  sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag, makeup_credit_id)
      values (${A.id}, ${B1}, ${f.classId}, ${f.enrolmentId}, ${f.studentId}, ${day}, ${day}, 'makeup', ${creditId}) returning id::text`;
/** Books the credit into the session: the place, then the credit (the service's order). */
async function book(tx: Tx, f: Fixture, s: { id: string; day: string }): Promise<string> {
  const p = await one<{ id: string }>(tx, placeSql(f, s.day));
  await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${s.id}, version = version + 1 where id = ${f.creditId}`);
  return p.id;
}
const markPlace = (tx: Tx, f: Fixture, placeId: string, s: { id: string }, status: string) =>
  tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                 values (${A.id}, ${B1}, ${s.id}, ${f.classId}, ${placeId}, ${f.studentId}, ${status})
                 on conflict (tenant_id, class_session_id, student_id) do update set status = excluded.status`);
const syncPlaces = (tx: Tx, sessionId: string, studentIds: string[]) =>
  rows<{ student_id: string; credit_id: string; class_enrolment_id: string; outcome: string; kind: string; mark: string }>(
    tx,
    sql`select student_id::text, credit_id::text, class_enrolment_id::text, outcome, kind, mark
          from app_makeup_credit_sync_places(${sessionId}::uuid, ${`{${studentIds.join(",")}}`}::uuid[])`,
  );
const credit = (tx: Tx, id: string) =>
  one<{ status: string; scheduled_class_session_id: string | null; scheduled_room_booking_id: string | null; used: boolean }>(
    tx,
    sql`select status, scheduled_class_session_id::text, scheduled_room_booking_id::text, used_at is not null as used from makeup_credit where id = ${id}`,
  );
const used = async (tx: Tx, enrolmentId: string) =>
  (await one<{ n: number }>(tx, sql`select sessions_used as n from app_enrolment_sessions_left(array[${enrolmentId}]::uuid[])`)).n;
/** The earned-tuition input "attended" (as of the end of next month) for the enrolment. */
const attended = async (tx: Tx, enrolmentId: string) =>
  (
    await one<{ n: number }>(
      tx,
      sql`select attended_close as n from app_earned_tuition_inputs(null, date_trunc('month', current_date)::date,
                                                                   (date_trunc('month', current_date) + interval '2 months - 1 day')::date)
           where enrolment_id = ${enrolmentId}`,
    )
  )?.n ?? 0;
/** A room booking for a make-up at branch 1, led by the teacher login, starting `startsIn` from now. */
const bookingSql = (f: Fixture, startsIn: string, opts: { teacher?: boolean; purpose?: string } = {}) =>
  sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
      select ${A.id}, ${B1}, ${f.roomId}, x.s, x.s + interval '60 minutes', ${opts.purpose ?? "makeup"},
             ${opts.teacher === false ? null : TEACHER_PROFILE.id}, 2
        from (select date_trunc('minute', now()) + ${startsIn}::interval + interval '17 days' * 0 as s) x
      returning id::text`;

// ===== Make-up places ===============================================================================

describe("a make-up place names the credit it spends (0132)", () => {
  it("same enrolment and student, credit available or booked, only on make-up places, never changed", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const out: Record<string, string> = {};
      // Sales of branch 2 only do not plan at branch 1; the branch manager of branch 1 does.
      await as(tx, ctx("branch_manager"));
      out.regularWithCredit = failed(
        await attempt(
          tx,
          sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, tag, makeup_credit_id)
              values (${A.id}, ${B1}, ${f.classId}, ${f.enrolmentId}, ${f.studentId}, current_date, 'regular', ${f.creditId})`,
        ),
      );
      // Another enrolment's credit (any other credit of the tenant at branch 1): the composite key.
      const other = await one<{ id: string } | undefined>(
        tx,
        sql`select id::text from makeup_credit where enrolment_id <> ${f.enrolmentId} and branch_id = ${B1} limit 1`,
      );
      if (other) out.otherEnrolment = failed(await attempt(tx, placeSql(f, f.laterSession.day, other.id)));
      const placeId = (await one<{ id: string }>(tx, placeSql(f, f.laterSession.day))).id;
      out.changeCredit = failed(await attempt(tx, sql`update class_enrolment set makeup_credit_id = null where id = ${placeId}`));
      // A spent credit opens no place: expire it (a manager may), then try another day.
      await tx.execute(sql`update makeup_credit set status = 'expired', version = version + 1 where id = ${f.creditId}`);
      out.expired = failed(await attempt(tx, placeSql(f, f.nowSession.day)));
      return out;
    });
    expect(r.regularWithCredit).toBe("class_enrolment_makeup_credit_check");
    if (r.otherEnrolment) expect(r.otherEnrolment).toBe("class_enrolment_makeup_credit_fk");
    // The app role has no UPDATE grant on the column.
    expect(r.changeCredit).toBe("42501");
    expect(r.expired).toBe("class_enrolment_makeup_credit");
  });
});

// ===== Attendance on a make-up place (AC4) ===========================================================

describe("app_makeup_credit_sync_places: the make-up's mark moves the credit (#126 AC4)", () => {
  it("present -> used, corrected to absent -> available, corrected back to present -> used again; excused also releases", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("branch_manager"));
      const placeId = await book(tx, f, f.nowSession);
      const booked = await credit(tx, f.creditId);
      await markPlace(tx, f, placeId, f.nowSession, "present");
      const present = await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      const afterPresent = await credit(tx, f.creditId);
      const again = await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      await markPlace(tx, f, placeId, f.nowSession, "absent");
      const absent = await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      const afterAbsent = await credit(tx, f.creditId);
      await markPlace(tx, f, placeId, f.nowSession, "late");
      const late = await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      const afterLate = await credit(tx, f.creditId);
      await markPlace(tx, f, placeId, f.nowSession, "excused");
      const excused = await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      return {
        booked,
        present: present.map((x) => [x.outcome, x.mark, x.credit_id === f.creditId, x.class_enrolment_id === placeId]),
        afterPresent,
        again,
        absent: absent.map((x) => [x.outcome, x.mark]),
        afterAbsent,
        late: late.map((x) => [x.outcome, x.mark]),
        afterLate,
        excused: excused.map((x) => [x.outcome, x.mark]),
        final: (await credit(tx, f.creditId)).status,
      };
    });
    expect(r.booked).toMatchObject({ status: "scheduled", scheduled_room_booking_id: null });
    expect(r.present).toEqual([["used", "present", true, true]]);
    expect(r.afterPresent).toMatchObject({ status: "used", used: true });
    expect(r.again).toEqual([]);
    expect(r.absent).toEqual([["released", "absent"]]);
    expect(r.afterAbsent).toEqual({ status: "available", scheduled_class_session_id: null, scheduled_room_booking_id: null, used: false });
    expect(r.late).toEqual([["used", "late"]]);
    expect(r.afterLate).toMatchObject({ status: "used" });
    expect(r.excused).toEqual([["released", "excused"]]);
    expect(r.final).toBe("available");
  });

  it("the session's teacher, the owner and a branch manager only; sales, accountant and HR are refused", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const placeId = await book(tx, f, f.nowSession);
      await markPlace(tx, f, placeId, f.nowSession, "present");
      const out: Record<string, unknown> = {};
      for (const role of ["sales", "accountant", "hr"] as const) {
        await as(tx, ctx(role, [B1, B2]));
        out[role] = failed(await attempt(tx, sql`select * from app_makeup_credit_sync_places(${f.nowSession.id}::uuid, array[${f.studentId}]::uuid[])`));
      }
      await as(tx, ctx("teacher"));
      out.otherTeacher = failed(await attempt(tx, sql`select * from app_makeup_credit_sync_places(${f.nowSession.id}::uuid, array[${f.studentId}]::uuid[])`));
      await as(tx, ctx("owner"));
      await tx.execute(sql`update class_session set teacher_id = ${TEACHER_PROFILE.id} where id = ${f.nowSession.id}`);
      await as(tx, ctx("teacher"));
      out.teacher = (await syncPlaces(tx, f.nowSession.id, [f.studentId])).map((x) => x.outcome);
      out.after = await one(tx, sql`select app_current_actor_type() as actor, app_current_role() as role`);
      out.teacherReadsCredit = (await rows(tx, sql`select 1 from makeup_credit where id = ${f.creditId}`)).length;
      return out;
    });
    expect(r).toEqual({
      sales: "makeup_credit_sync_role",
      accountant: "makeup_credit_sync_role",
      hr: "makeup_credit_sync_role",
      otherTeacher: "makeup_credit_sync_role",
      teacher: ["used"],
      after: { actor: "user", role: "teacher" },
      teacherReadsCredit: 0,
    });
  });

  it("a credit rebooked elsewhere after an absent mark refuses a later correction to present (makeup_place_credit_moved)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const placeId = await book(tx, f, f.nowSession);
      await markPlace(tx, f, placeId, f.nowSession, "absent");
      await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      await book(tx, f, f.laterSession);
      await markPlace(tx, f, placeId, f.nowSession, "present");
      return failed(await attempt(tx, sql`select * from app_makeup_credit_sync_places(${f.nowSession.id}::uuid, array[${f.studentId}]::uuid[])`));
    });
    expect(r).toBe("makeup_place_credit_moved");
  });

  it("used -> available only through the definers: the owner cannot release a used credit directly", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const placeId = await book(tx, f, f.nowSession);
      await markPlace(tx, f, placeId, f.nowSession, "present");
      await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      return failed(await attempt(tx, sql`update makeup_credit set status = 'available', version = version + 1 where id = ${f.creditId}`));
    });
    expect(r).toBe("makeup_credit_final");
  });
});

// ===== Sessions used =================================================================================

describe("sessions used count a make-up through its credit (0132 §6)", () => {
  it("excused miss: not used; make-up present: +1 (the credit, not the mark); absent on the make-up: 0 again", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const base = { used: await used(tx, f.enrolmentId), attended: await attended(tx, f.enrolmentId) };
      const placeId = await book(tx, f, f.nowSession);
      await markPlace(tx, f, placeId, f.nowSession, "present");
      // Before the sync the place's mark alone counts nothing (it names a credit).
      const markOnly = { used: await used(tx, f.enrolmentId), attended: await attended(tx, f.enrolmentId) };
      await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      const taken = { used: await used(tx, f.enrolmentId), attended: await attended(tx, f.enrolmentId) };
      await markPlace(tx, f, placeId, f.nowSession, "absent");
      await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      const missed = { used: await used(tx, f.enrolmentId), attended: await attended(tx, f.enrolmentId) };
      // The accountant (finance reader) gets the same input.
      await markPlace(tx, f, placeId, f.nowSession, "present");
      await syncPlaces(tx, f.nowSession.id, [f.studentId]);
      await as(tx, ctx("accountant"));
      const accountant = await attended(tx, f.enrolmentId);
      return { base, markOnly, taken, missed, accountant };
    });
    expect(r.markOnly).toEqual(r.base);
    expect(r.taken).toEqual({ used: r.base.used + 1, attended: r.base.attended + 1 });
    expect(r.missed).toEqual(r.base);
    expect(r.accountant).toBe(r.base.attended + 1);
  });
});

// ===== Separate make-up sessions (AC3) ===============================================================

describe("separate make-up sessions: a room booking with a teacher (#126 AC3, AC4)", () => {
  it("a credit is booked only into a booked make-up booking with a teacher; sales may book it", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const noTeacher = (await one<{ id: string }>(tx, bookingSql(f, "3 days", { teacher: false }))).id;
      const meeting = (await one<{ id: string }>(tx, bookingSql(f, "4 days", { purpose: "meeting" }))).id;
      const good = (await one<{ id: string }>(tx, bookingSql(f, "6 days"))).id;
      const to = (id: string) => sql`update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${id}, version = version + 1 where id = ${f.creditId}`;
      const out: Record<string, unknown> = {};
      out.noTeacher = failed(await attempt(tx, to(noTeacher)));
      out.meeting = failed(await attempt(tx, to(meeting)));
      out.both = failed(
        await attempt(
          tx,
          sql`update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${good}, scheduled_class_session_id = ${f.laterSession.id} where id = ${f.creditId}`,
        ),
      );
      await as(tx, ctx("sales", [B1]));
      out.sales = failed(await attempt(tx, to(good)));
      out.credit = await credit(tx, f.creditId);
      // A booking holding a make-up keeps its purpose; cancelling it releases the credit.
      await as(tx, ctx("branch_manager"));
      out.purpose = failed(await attempt(tx, sql`update room_booking set purpose = 'meeting' where id = ${good}`));
      await tx.execute(sql`update room_booking set status = 'cancelled' where id = ${good}`);
      out.afterCancel = await credit(tx, f.creditId);
      return out;
    });
    expect(r.noTeacher).toBe("makeup_credit_booking");
    expect(r.meeting).toBe("makeup_credit_booking");
    expect(r.both).toBe("makeup_credit_scheduled_check");
    expect(r.sales).toBe("ok");
    expect(r.credit).toMatchObject({ status: "scheduled", scheduled_class_session_id: null });
    expect(r.purpose).toBe("room_booking_makeup_purpose");
    expect(r.afterCancel).toMatchObject({ status: "available", scheduled_room_booking_id: null });
  });

  it("roster and mark: the booking's teacher in the window, the owner and branch managers; HR, sales and accountant cannot mark; a used booking credit counts once", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const base = await used(tx, f.enrolmentId);
      const b = (await one<{ id: string }>(tx, bookingSql(f, "-1 hour"))).id;
      const future = (await one<{ id: string }>(tx, bookingSql(f, "2 days"))).id;
      await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${b}, version = version + 1 where id = ${f.creditId}`);
      const roster = async (c: RequestContext) => {
        await as(tx, c);
        return (await rows<{ credit_id: string; student_name: string; status: string }>(tx, sql`select credit_id::text, student_name, status from app_makeup_booking_roster(${b}::uuid)`)).map(
          (x) => [x.credit_id === f.creditId, x.status, x.student_name.length > 0],
        );
      };
      const mark = (attended: boolean, booking = b) => sql`select outcome from app_makeup_booking_mark(${booking}::uuid, ${f.creditId}::uuid, ${attended})`;
      const out: Record<string, unknown> = {};
      out.rosterTeacher = await roster(ctx("teacher"));
      out.rosterAccountant = await roster(ctx("accountant"));
      out.rosterHr = await roster(ctx("hr"));
      for (const role of ["hr", "sales", "accountant"] as const) {
        await as(tx, ctx(role, [B1, B2]));
        out[`mark_${role}`] = failed(await attempt(tx, mark(true)));
      }
      // Before the start: the teacher's window is not open yet; a manager is told it has not started.
      await as(tx, ctx("teacher"));
      out.teacherEarly = failed(await attempt(tx, mark(true, future)));
      await as(tx, ctx("branch_manager"));
      out.notStarted = failed(await attempt(tx, mark(true, future)));
      await as(tx, ctx("teacher"));
      out.teacher = (await rows<{ outcome: string }>(tx, mark(true))).map((x) => x.outcome);
      out.again = (await rows<{ outcome: string }>(tx, mark(true))).map((x) => x.outcome);
      await as(tx, ctx("owner"));
      out.usedCount = (await used(tx, f.enrolmentId)) - base;
      await as(tx, ctx("branch_manager"));
      out.notAttended = (await rows<{ outcome: string }>(tx, mark(false))).map((x) => x.outcome);
      out.credit = await credit(tx, f.creditId);
      out.releasedCount = (await used(tx, f.enrolmentId)) - base;
      out.notOnBooking = failed(await attempt(tx, mark(true)));
      return out;
    });
    expect(r.rosterTeacher).toEqual([[true, "scheduled", true]]);
    expect(r.rosterAccountant).toEqual([[true, "scheduled", true]]);
    expect(r.rosterHr).toEqual([]);
    expect(r.mark_hr).toBe("makeup_booking_mark_role");
    expect(r.mark_sales).toBe("makeup_booking_mark_role");
    expect(r.mark_accountant).toBe("makeup_booking_mark_role");
    expect(r.teacherEarly).toBe("makeup_booking_mark_role");
    expect(r.notStarted).toBe("makeup_booking_not_open");
    expect(r.teacher).toEqual(["used"]);
    expect(r.again).toEqual(["unchanged"]);
    expect(r.usedCount).toBe(1);
    expect(r.notAttended).toEqual(["released"]);
    expect(r.credit).toMatchObject({ status: "available", scheduled_room_booking_id: null });
    expect(r.releasedCount).toBe(0);
    expect(r.notOnBooking).toBe("makeup_booking_credit");
  });
});

// ===== Releases ======================================================================================

describe("a cancelled, moved or deleted session releases its make-ups (0132 §5)", () => {
  it("cancelled or moved to another day: credit available, unmarked place removed; a move within the day keeps both", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("branch_manager"));
      const place = async () => (await rows(tx, sql`select 1 from class_enrolment where makeup_credit_id = ${f.creditId}`)).length;
      const p1 = await book(tx, f, f.laterSession);
      // A shift within the local day: 30 minutes later, or earlier when that would cross local midnight (the session is
      // now() + 5 days, so it falls in the last half hour of the day for 30 minutes of every day).
      await tx.execute(sql`update class_session
                              set starts_at = starts_at + shift.d, ends_at = ends_at + shift.d
                             from (select case when (starts_at + interval '30 minutes') at time zone 'Asia/Ho_Chi_Minh' >= date_trunc('day', starts_at at time zone 'Asia/Ho_Chi_Minh') + interval '1 day'
                                               then interval '-30 minutes' else interval '30 minutes' end as d
                                     from class_session where id = ${f.laterSession.id}) shift
                            where id = ${f.laterSession.id}`);
      const sameDay = { credit: (await credit(tx, f.creditId)).status, place: await place() };
      await tx.execute(sql`update class_session set starts_at = starts_at + interval '2 days', ends_at = ends_at + interval '2 days' where id = ${f.laterSession.id}`);
      const otherDay = { credit: (await credit(tx, f.creditId)).status, place: await place() };
      await as(tx, ctx("sales", [B1]));
      const day = (await one<{ day: string }>(tx, sql`select ((starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as day from class_session where id = ${f.laterSession.id}`)).day;
      await book(tx, f, { id: f.laterSession.id, day });
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${f.laterSession.id}`);
      const cancelled = { credit: (await credit(tx, f.creditId)).status, place: await place() };
      return { p1: !!p1, sameDay, otherDay, cancelled };
    });
    expect(r.sameDay).toEqual({ credit: "scheduled", place: 1 });
    expect(r.otherDay).toEqual({ credit: "available", place: 0 });
    expect(r.cancelled).toEqual({ credit: "available", place: 0 });
  });

  it("a deleted session (a class's new plan) releases instead of failing on the credit's key", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      await book(tx, f, f.laterSession);
      const del = failed(await attempt(tx, sql`delete from class_session where id = ${f.laterSession.id}`));
      await tx.execute(sql`delete from class_session where id = ${f.laterSession.id}`);
      return { del, credit: (await credit(tx, f.creditId)).status };
    });
    expect(r).toEqual({ del: "ok", credit: "available" });
  });
});

// ===== Ending an enrolment with a booked make-up (0129, #196) ========================================

describe("ending an enrolment with a booked make-up place (0129's enrolment_roster_closed)", () => {
  // A make-up place is a one-day place (left_on = joined_on): 0129's deferred trigger counts it as
  // open only when its day is after the enrolment's end date. app_enrolment_end (refunds and
  // transfers; internal, so through the owner role) removes the places from the end on, make-up
  // places included, so a booked make-up never blocks ending the enrolment.
  it("a make-up place after the end date is refused; app_enrolment_end removes it and passes the roster check", async () => {
    const own = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
    let r: { byHand: string; end: string; place: number; open: number } | undefined;
    try {
      await withTenant(
        ctx("owner"),
        async (tx) => {
          const f = await fixture(tx);
          await book(tx, f, f.laterSession);
          // Ended by hand with the make-up place (in five days) left after the end date: refused.
          const byHand = failed(
            await attempt(
              tx,
              sql.raw(`do $$ begin
                 update class_enrolment set left_on = current_date
                  where enrolment_id = '${f.enrolmentId}' and tag = 'regular' and (left_on is null or left_on > current_date);
                 update enrolment set status = 'finished', end_date = current_date where id = '${f.enrolmentId}';
                 set constraints enrolment_roster_closed immediate;
               end $$`),
            ),
          );
          await tx.execute(sql`set constraints enrolment_roster_closed deferred`);
          // Deferred while the function runs (it sets the status before it closes the places), then
          // checked at once, as at commit.
          await tx.execute(sql`select app_enrolment_end(${f.enrolmentId}::uuid, current_date + 1)`);
          const end = failed(await attempt(tx, sql`set constraints enrolment_roster_closed immediate`));
          const place = (await rows(tx, sql`select 1 from class_enrolment where makeup_credit_id = ${f.creditId}`)).length;
          const open = (
            await one<{ n: number }>(
              tx,
              sql`select count(*)::int as n from class_enrolment ce join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
                   where e.id = ${f.enrolmentId} and (ce.left_on is null or ce.left_on > e.end_date)`,
            )
          ).n;
          r = { byHand, end, place, open };
          throw new Rollback();
        },
        own.db,
      ).catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    } finally {
      await own.close();
    }
    expect(r).toEqual({ byHand: "enrolment_roster_open", end: "ok", place: 0, open: 0 });
  });
});

// ===== Rollback ======================================================================================

describe("rollback of 0132 (drizzle/down/0132_makeup_scheduling.sql)", () => {
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ place: boolean; booking: boolean; fn: boolean; trigger: boolean; action: boolean; older: boolean; rule: boolean }[]>`
        select exists (select 1 from information_schema.columns where table_name = 'class_enrolment' and column_name = 'makeup_credit_id') as place,
               exists (select 1 from information_schema.columns where table_name = 'makeup_credit' and column_name = 'scheduled_room_booking_id') as booking,
               exists (select 1 from pg_proc where proname = 'app_makeup_credit_sync_places') as fn,
               exists (select 1 from pg_trigger where tgname = 'class_session_makeup_release') as trigger,
               (select pg_get_constraintdef(oid) like '%''makeup_credit.scheduled''%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%''class.next_level_confirmed''%' from pg_constraint where conname = 'audit_log_action_check') as older,
               (select prosrc like '%makeup_credit_id IS NULL%' from pg_proc where proname = 'app_enrolment_sessions_left') as rule`
    )[0];

  it("refuses while a credit is booked into a room booking or a #126 audit entry exists, then removes everything; REAPPLY_0132 restores it", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        const o = ctx("owner");
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${o.userId}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${o.branchIds.join(",")}, true)`;
        const [c] = await tx<{ id: string }[]>`select id from makeup_credit where branch_id = ${B1} and status = 'available' limit 1`;
        const [room] = await tx<{ id: string }[]>`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, 'Phòng học bù (mẫu)', 10) returning id`;
        let refusedBooking = "no fixture";
        if (c && room) {
          // The seeded credit's expiry is fixed in time: put it well after the booking, whatever the date of the run.
          await tx`update makeup_credit set expires_at = now() + interval '90 days' where id = ${c.id}`;
          const [b] = await tx<{ id: string }[]>`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
            values (${A.id}, ${B1}, ${room.id}, now() + interval '40 days', now() + interval '40 days 1 hour', 'makeup', ${TEACHER_PROFILE.id}, 1) returning id`;
          await tx`update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${b.id}, version = version + 1 where id = ${c.id}`;
          refusedBooking = await tx
            .savepoint((sp) => sp.unsafe(DOWN_0132))
            .then(() => "ran")
            .catch((err: Error) => (/separate make-up sessions/.test(err.message) ? "refused" : err.message));
        }
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'makeup_credit.used', 'makeup_credit')`;
        await tx`alter table audit_log force row level security`;
        const refusedAudit = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0132))
          .then(() => "ran")
          .catch((err: Error) => (/remove them by hand before rolling back 0132/.test(err.message) ? "refused" : err.message));
        // 0133 (#139, idx 103) is newer: rolled back first (REAPPLY_0132 re-applies it last).
        await tx.unsafe(ROLLBACK_0133);
        await tx.unsafe(CLEAR_0132);
        await tx.unsafe(DOWN_0132);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0132);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0125);
        await tx.unsafe(REAPPLY_0125);
        out = { before, refusedBooking, refusedAudit, down, up, last: await state(tx) };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { place: true, booking: true, fn: true, trigger: true, action: true, older: true, rule: true };
    expect(out!.before).toEqual(on);
    expect(out!.refusedBooking).toBe("refused");
    expect(out!.refusedAudit).toBe("refused");
    expect(out!.down).toEqual({ place: false, booking: false, fn: false, trigger: false, action: false, older: true, rule: false });
    expect(out!.up).toEqual(on);
    expect(out!.last).toEqual(on);
    // 0133 (#139, idx 103) is newer: ROLLBACK_0132 runs it first and REAPPLY_0132 re-applies it last.
    // ROLLBACK_0130 (#370) runs 0132 first and REAPPLY_0130 re-applies it last; ROLLBACK_0129 and
    // older reach both only through 0130 (no second copy).
    expect(ROLLBACK_0132).toBe(`${ROLLBACK_0133}\n${CLEAR_0132}\n${DOWN_0132}`);
    expect(REAPPLY_0132).toBe(`${UP_0132}\n${REAPPLY_0133}`);
    expect(ROLLBACK_0132.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0132.split(UP_0133).length).toBe(2);
    expect(ROLLBACK_0125.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0125.split(UP_0133).length).toBe(2);
    // 0136 (#119, idx 105) is newer still, reached only through 0133 and 0135, once.
    expect(ROLLBACK_0125.split(DOWN_0136).length).toBe(2);
    expect(REAPPLY_0125.split(UP_0136).length).toBe(2);
    expect(ROLLBACK_0130).toBe(`${ROLLBACK_0132}\n${DOWN_0130}`);
    expect(REAPPLY_0130).toBe(`${UP_0130}\n${REAPPLY_0132}`);
    expect(ROLLBACK_0129).toBe(`${ROLLBACK_0130}\n${DOWN_0129}`);
    expect(REAPPLY_0129).toBe(`${UP_0129}\n${REAPPLY_0130}`);
    expect(ROLLBACK_0129.split(DOWN_0132).length).toBe(2);
    expect(REAPPLY_0129.split(UP_0132).length).toBe(2);
    expect(ROLLBACK_0125).toBe(`${ROLLBACK_0129}\n${CLEAR_0125}\n${DOWN_0125}`);
    expect(REAPPLY_0125).toBe(`${UP_0125}\n${REAPPLY_0129}`);
    expect(ROLLBACK_0125.split(DOWN_0132).length).toBe(2);
    expect(REAPPLY_0125.split(UP_0132).length).toBe(2);
  });
});
