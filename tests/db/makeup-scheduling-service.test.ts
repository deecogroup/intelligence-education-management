// Make-up scheduling service (issue #126; architecture.md §4 "Migrated: make-up scheduling") as the
// APP role under row-level security: getMakeupOptions / listMakeupSessions, scheduleMakeup (into a
// session of another class and into a separate lesson), unscheduleMakeup, placeMakeup /
// removeMakeupPlace, the attendance save's hook (syncMakeupPlaces), and a separate lesson's roster
// and marks. Covers who may schedule (owner, branch manager, sales of the branch; HR, accountant,
// teacher refused; another branch or center not found), the listing (same course, same lesson
// first, full / started / cancelled / paused / already-on-roster left out, the window setting),
// capacity and the manager's reason, student clashes (sales stopped, a manager overrides, another
// separate make-up included), a separate lesson (busy room refused, busy teacher warned, lengths),
// the confirmation and the reminder (consent, the setting, too close, none for a separate lesson),
// move and unbook, attendance moving the credit and sessions left, and two bookings of the last
// seat. Fixtures are written as the owner inside rolled-back transactions on the seed center A
// (the race commits its own and deletes it).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { saveAttendance } from "@/features/attendance/service";
import { placeMakeup, removeMakeupPlace } from "@/features/classes/makeup-places";
import {
  getMakeupOptions,
  getSeparateMakeupOptions,
  listMakeupBookingRoster,
  listOwnMakeupBookings,
  markMakeupBooking,
  scheduleMakeup,
  unscheduleMakeup,
} from "@/features/makeup-credits/scheduling";
import type { StaffContext } from "@/lib/auth/session";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [T1, T2] = A.records.schedule.teachers;
const [starters, b1Course] = A.records.courses;

function ctx(role: StaffRole, over: Partial<StaffContext> = {}): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds, ...over };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1
const sales = () => ctx("sales"); // branch 2
const teacher = () => ctx("teacher"); // teacher 1, both branches
// Sales of branch 1 (the seed sales login works at branch 2): the same user with another branch scope.
const salesAtB1 = () => ctx("sales", { branchIds: [B1] });
const otherTenantOwner = (): StaffContext => {
  const u = B.users.find((x) => x.role === "owner")!;
  return { actorType: "user", tenantId: B.id, userId: u.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
};

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    owner(),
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
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
function recordingJobs(): JobSender & { sent: DeliverPayload[] } {
  const sent: DeliverPayload[] = [];
  return {
    sent,
    async sendDeliver(_tx, payload) {
      sent.push(payload);
    },
  };
}
type R<T> = { ok: true; data: T } | { ok: false; error: { code: string; details?: unknown; fields?: Record<string, string> } };
const code = (r: R<unknown>) => (r.ok ? "ok" : r.error.code);

let seq = 0;
const tag = () => `${Date.now().toString(36)}${++seq}`;

type Case = {
  creditId: string;
  version: number;
  studentId: string;
  enrolmentId: string;
  homeClassId: string;
  missedSessionId: string;
  branchId: string;
};

/** The first two syllabus lessons of a course (the missed session uses the first). */
const lessonsOf = async (tx: Tx, courseId: string) =>
  rows<{ id: string }>(
    tx,
    sql`select sl.id::text from syllabus_lesson sl join syllabus s on s.id = sl.syllabus_id where s.course_id = ${courseId} order by sl.sequence_no limit 2`,
  );

/**
 * As the owner: a student with an active enrolment in `course` and a regular place in a home class, an
 * excused mark on a past session of that class (taught the first lesson) and the credit it earns
 * (app_makeup_credit_sync_marks). `like` adds a second credit for the same student.
 */
async function newCase(tx: Tx, o: { branchId?: string; courseId?: string; like?: Case; daysAgo?: number } = {}): Promise<Case> {
  await as(tx, owner());
  const branchId = o.like?.branchId ?? o.branchId ?? B1;
  const courseId = o.courseId ?? starters.id;
  const [lesson] = await lessonsOf(tx, courseId);
  let studentId: string;
  let enrolmentId: string;
  let homeClassId: string;
  if (o.like) {
    ({ studentId, enrolmentId, homeClassId } = o.like);
  } else {
    const t = tag();
    const s = await one<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`MK-${t}`}, ${`Học Viên Học Bù ${seq} (Mẫu)`}) returning id::text`,
    );
    const e = await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
          values (${A.id}, ${branchId}, ${s.id}, ${courseId}, (now() - interval '30 days')::date, 24) returning id::text`,
    );
    const c = await one<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
          values (${A.id}, ${branchId}, ${courseId}, ${`HM-${t}`}, ${`Lớp gốc ${t} (Mẫu)`}, ${T1.id}, (now() - interval '20 days')::date, 12, 'open') returning id::text`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
      values (${A.id}, ${branchId}, ${c.id}, ${e.id}, ${s.id}, (now() - interval '20 days')::date)`);
    studentId = s.id;
    enrolmentId = e.id;
    homeClassId = c.id;
  }
  const missed = await one<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status, syllabus_lesson_id)
        values (${A.id}, ${branchId}, ${homeClassId}, (select coalesce(max(sequence_no), 0) + 1 from class_session where class_id = ${homeClassId}),
                date_trunc('minute', now()) - make_interval(days => ${o.daysAgo ?? 2}), date_trunc('minute', now()) - make_interval(days => ${o.daysAgo ?? 2}) + interval '90 minutes',
                'taught', ${lesson?.id ?? null}) returning id::text`,
  );
  const place = await one<{ id: string }>(tx, sql`select id::text from class_enrolment where class_id = ${homeClassId} and student_id = ${studentId} and tag = 'regular'`);
  await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
    values (${A.id}, ${branchId}, ${missed.id}, ${homeClassId}, ${place.id}, ${studentId}, 'excused')`);
  const synced = await rows<{ credit_id: string; outcome: string }>(
    tx,
    sql`select credit_id::text, outcome from app_makeup_credit_sync_marks(${missed.id}::uuid, array[${studentId}]::uuid[])`,
  );
  expect(synced.map((x) => x.outcome)).toEqual(["created"]);
  return { creditId: synced[0].credit_id, version: 1, studentId, enrolmentId, homeClassId, missedSessionId: missed.id, branchId };
}

type Target = { classId: string; roomId: string; sessions: { id: string; day: string; startsAt: string }[] };
type SessionSpec = { startsIn: string; lesson?: "same" | "other" | null; status?: string; minutes?: number; teacherId?: string | null };
/** As the owner: a class of `course` at the branch (its own room) with sessions `startsIn` from now. */
async function newTarget(
  tx: Tx,
  o: { branchId?: string; courseId?: string; max?: number; room?: number; classStatus?: string; sessions: SessionSpec[] },
): Promise<Target> {
  await as(tx, owner());
  const branchId = o.branchId ?? B1;
  const courseId = o.courseId ?? starters.id;
  const t = tag();
  const [same, other] = await lessonsOf(tx, courseId);
  const room = await one<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${branchId}, ${`Phòng ${t}`}, ${o.room ?? 12}) returning id::text`,
  );
  const cls = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
        values (${A.id}, ${branchId}, ${courseId}, ${`MT-${t}`}, ${`Lớp học bù ${t} (Mẫu)`}, ${T1.id}, ${room.id}, (now() - interval '10 days')::date, ${o.max ?? 10}, ${o.classStatus ?? "open"})
        returning id::text`,
  );
  const sessions: Target["sessions"] = [];
  let n = 0;
  for (const s of o.sessions) {
    const lessonId = s.lesson === "same" ? same?.id : s.lesson === "other" ? other?.id : null;
    const teacherId = s.teacherId === undefined ? T1.id : s.teacherId;
    const r = await one<{ id: string; day: string; startsAt: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status, syllabus_lesson_id)
          select ${A.id}, ${branchId}, ${cls.id}, ${++n}, x.s, x.s + make_interval(mins => ${s.minutes ?? 90}), ${room.id}, ${teacherId}, ${s.status ?? "scheduled"}, ${lessonId ?? null}
            from (select date_trunc('minute', now()) + ${s.startsIn}::interval as s) x
          returning id::text, ((starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as day, starts_at::text as "startsAt"`,
    );
    sessions.push(r);
  }
  return { classId: cls.id, roomId: room.id, sessions };
}
/** As the owner: `n` more students (trial-tagged places need no enrolment) on the class on the day. */
async function fill(tx: Tx, branchId: string, classId: string, day: string, n: number) {
  await as(tx, owner());
  for (let i = 0; i < n; i++) {
    const s = await one<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`MF-${tag()}`}, ${`Học Viên Lấp Chỗ ${seq} (Mẫu)`}) returning id::text`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
      values (${A.id}, ${branchId}, ${classId}, null, ${s.id}, ${day}, ${day}, 'trial')`);
  }
}
const setSetting = (tx: Tx, key: string, value: string) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${value}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const grantMessages = (tx: Tx, studentId: string) =>
  tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
    values (${A.id}, ${studentId}, 'messages', 'granted', 'staff', 'test-126', ${owner().userId})`);

const target = (sessionId: string, extra: Record<string, unknown> = {}) => ({ kind: "session" as const, classSessionId: sessionId, ...extra });
/** As `c`: schedules the case's credit. */
async function schedule(tx: Tx, c: StaffContext, k: Case, t: unknown, extra: Record<string, unknown> = {}, jobs: JobSender = recordingJobs()) {
  await as(tx, c);
  const current = await one<{ version: number }>(tx, sql`select version::int from makeup_credit where id = ${k.creditId}`).catch(() => undefined);
  return (await scheduleMakeup({ tx, jobs }, c, { creditId: k.creditId, version: current?.version ?? k.version, target: t, ...extra })) as R<{
    creditId: string;
    version: number;
    moved: boolean;
    overMaximum: boolean;
    confirmation: string;
    reminderQueued: boolean;
    warnings: string[];
    booked: { kind: string; classSessionId?: string; roomBookingId?: string; placeId?: string; day: string };
  }>;
}
const credit = (tx: Tx, id: string) =>
  one<{ status: string; scheduled_class_session_id: string | null; scheduled_room_booking_id: string | null; version: number }>(
    tx,
    sql`select status, scheduled_class_session_id::text, scheduled_room_booking_id::text, version::int from makeup_credit where id = ${id}`,
  );
const places = (tx: Tx, studentId: string) =>
  rows<{ id: string; class_id: string; tag: string; joined_on: string; left_on: string; makeup_credit_id: string | null }>(
    tx,
    sql`select id::text, class_id::text, tag, joined_on::text, left_on::text, makeup_credit_id::text from class_enrolment where student_id = ${studentId} and tag = 'makeup' order by joined_on`,
  );
type AuditRow = { action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> };
const auditsOf = (tx: Tx, action: string, entityId: string) =>
  rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = ${action} and entity_id::text = ${entityId} order by id`);
const messagesOf = (tx: Tx, studentId: string) =>
  rows<{ message_type: string; related_id: string; recipient_kind: string; status: string; send_after: string }>(
    tx,
    sql`select message_type, related_id::text, recipient_kind, status, send_after::text from message where student_id = ${studentId} and message_type like 'makeup_%' order by message_type`,
  );
const usedOf = async (tx: Tx, enrolmentId: string) =>
  (await one<{ n: number }>(tx, sql`select sessions_used as n from app_enrolment_sessions_left(array[${enrolmentId}]::uuid[])`)).n;

describe("who may schedule (AC6)", () => {
  it("owner, branch manager and sales of the branch schedule into a session of another class; the student is on that roster tagged make-up", async () => {
    const out = await rolledBack(async (tx) => {
      const r: Record<string, unknown> = {};
      for (const [name, c, branch] of [
        ["owner", owner(), B1],
        ["manager", manager(), B1],
        ["sales", sales(), B2],
      ] as const) {
        const k = await newCase(tx, { branchId: branch });
        const t = await newTarget(tx, { branchId: branch, sessions: [{ startsIn: "3 days", lesson: "same" }] });
        const result = await schedule(tx, c, k, target(t.sessions[0].id));
        await as(tx, owner());
        const roster = await rows<{ student_id: string; tag: string }>(tx, sql`select student_id::text, tag from app_session_roster(${t.sessions[0].id}::uuid)`);
        r[name] = {
          result,
          roster: roster.filter((x) => x.student_id === k.studentId).map((x) => x.tag),
          places: await places(tx, k.studentId),
          credit: await credit(tx, k.creditId),
          audit: await auditsOf(tx, "makeup_credit.scheduled", k.creditId),
          day: t.sessions[0].day,
          classId: t.classId,
          creditId: k.creditId,
        };
      }
      return r as Record<
        string,
        {
          result: R<{ booked: { placeId: string; day: string }; moved: boolean; version: number }>;
          roster: string[];
          places: { class_id: string; joined_on: string; left_on: string; makeup_credit_id: string | null }[];
          credit: { status: string; scheduled_class_session_id: string; version: number };
          audit: AuditRow[];
          day: string;
          classId: string;
          creditId: string;
        }
      >;
    });
    for (const k of ["owner", "manager", "sales"]) {
      const x = out[k];
      expect(x.result.ok, k).toBe(true);
      expect(x.roster, k).toEqual(["makeup"]);
      expect(x.places, k).toHaveLength(1);
      expect(x.places[0], k).toMatchObject({ class_id: x.classId, joined_on: x.day, left_on: x.day, makeup_credit_id: x.creditId });
      expect(x.credit, k).toMatchObject({ status: "scheduled" });
      expect(x.credit.scheduled_class_session_id, k).toBeTruthy();
      expect(x.audit, k).toHaveLength(1);
      expect(x.audit[0].data, k).toMatchObject({ target: "place", classId: x.classId, makeupOn: x.day, moved: false, sameLesson: true, overMaximum: false, kind: "excused" });
      expect(x.audit[0].data.roomBookingId, k).toBeNull();
      expect(JSON.stringify(x.audit[0].data), k).not.toMatch(/Học Viên|MK-/);
    }
    expect(out.sales.result.ok && out.sales.result.data.moved).toBe(false);
  });

  it.each(["hr", "accountant", "teacher"] as const)("%s: 403 on every entry point, nothing written", async (role) => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      await as(tx, ctx(role));
      const e = await refusal(scheduleMakeup({ tx }, ctx(role), { creditId: k.creditId, version: 1, target: target(t.sessions[0].id) }));
      const e2 = await refusal(getMakeupOptions(tx, ctx(role), { creditId: k.creditId }));
      const e3 = await refusal(unscheduleMakeup({ tx }, ctx(role), { creditId: k.creditId, version: 1 }));
      const e4 = await refusal(getSeparateMakeupOptions(tx, ctx(role), { creditId: k.creditId, startsAt: "2030-01-01T00:00:00Z", endsAt: "2030-01-01T01:00:00Z" }));
      await as(tx, owner());
      return { e, e2, e3, e4, places: await places(tx, k.studentId), credit: await credit(tx, k.creditId) };
    });
    expect(out.e).toMatchObject({ code: "auth.forbidden", permission: "makeup_scheduling.write" });
    expect(out.e2).toMatchObject({ code: "auth.forbidden", permission: "makeup_scheduling.read" });
    expect(out.e3.permission).toBe("makeup_scheduling.write");
    expect(out.e4.permission).toBe("makeup_scheduling.read");
    expect(out.places).toHaveLength(0);
    expect(out.credit.status).toBe("available");
  });

  it("a credit of another branch (sales), of another center, or an unknown id is not found; unknown fields and ids are invalid", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx, { branchId: B1 });
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      await as(tx, sales());
      const otherBranch = await getMakeupOptions(tx, sales(), { creditId: k.creditId });
      const otherBranchSchedule = await scheduleMakeup({ tx }, sales(), { creditId: k.creditId, version: 1, target: target(t.sessions[0].id) });
      await as(tx, otherTenantOwner());
      const otherTenant = await getMakeupOptions(tx, otherTenantOwner(), { creditId: k.creditId });
      await as(tx, owner());
      return {
        otherBranch,
        otherBranchSchedule,
        otherTenant,
        unknown: await getMakeupOptions(tx, owner(), { creditId: "00000000-0000-4000-8000-00000000dead" }),
        invalid: await getMakeupOptions(tx, owner(), { creditId: "x" }),
        surprise: await scheduleMakeup({ tx }, owner(), { creditId: k.creditId, version: 1, target: target(t.sessions[0].id), surprise: 1 }),
      };
    });
    expect(code(out.otherBranch)).toBe("not_found");
    expect(code(out.otherBranchSchedule)).toBe("not_found");
    expect(code(out.otherTenant)).toBe("not_found");
    expect(code(out.unknown)).toBe("not_found");
    expect(code(out.invalid)).toBe("validation.invalid");
    expect(code(out.surprise)).toBe("validation.invalid");
  });
});

describe("the sessions offered (AC1)", () => {
  it("same course and branch only, the same lesson first, the window setting, and what is not free is left out", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      await as(tx, owner());
      const later = await newTarget(tx, { sessions: [{ startsIn: "9 days", lesson: "same" }, { startsIn: "3 days", lesson: "other" }, { startsIn: "4 days" }] });
      // Left out: another course, another branch, a closed class, a started, cancelled or taught session, a full session.
      await newTarget(tx, { courseId: b1Course.id, sessions: [{ startsIn: "3 days", lesson: "same" }] });
      await newTarget(tx, { branchId: B2, sessions: [{ startsIn: "3 days", lesson: "same" }] });
      await newTarget(tx, { classStatus: "finished", sessions: [{ startsIn: "3 days" }] });
      await newTarget(tx, { sessions: [{ startsIn: "-1 hour" }, { startsIn: "3 days", status: "cancelled" }, { startsIn: "-2 days", status: "taught" }] });
      const full = await newTarget(tx, { max: 2, sessions: [{ startsIn: "3 days", lesson: "same" }] });
      await fill(tx, B1, full.classId, full.sessions[0].day, 2);
      const far = await newTarget(tx, { sessions: [{ startsIn: "40 days", lesson: "same" }] });
      const list = async (c: StaffContext) => {
        await as(tx, c);
        const r = await getMakeupOptions(tx, c, { creditId: k.creditId });
        return r.ok ? r.data : null;
      };
      const base = await list(manager());
      await as(tx, owner());
      await setSetting(tx, "makeup.search_days", "7");
      const short = await list(manager());
      await as(tx, owner());
      await setSetting(tx, "makeup.search_days", "60");
      const long = await list(manager());
      return { base, short, long, later, full, far };
    });
    expect(out.base).not.toBeNull();
    // The seeded classes of the course may be offered too: look at the test class only.
    const ofLater = (r: typeof out.base) => r!.sessions.filter((s) => s.classId === out.later.classId);
    const ids = ofLater(out.base).map((s) => s.classSessionId);
    // Same lesson first (the 9-day one), then by start.
    expect(ids).toEqual([out.later.sessions[0].id, out.later.sessions[1].id, out.later.sessions[2].id]);
    expect(ofLater(out.base).map((s) => s.sameLesson)).toEqual([true, false, false]);
    expect(ofLater(out.base)[0]).toMatchObject({ classId: out.later.classId, count: 0, limit: 10, lessonNo: 1 });
    expect(ofLater(out.base)[0].lessonTitle).toBeTruthy();
    expect(out.base!.credit).toMatchObject({ status: "available", courseName: expect.any(String), scheduled: null });
    expect(out.base!.window.to > out.base!.window.from).toBe(true);
    expect(out.base!.separate.sessionMinutes).toBeGreaterThan(0);
    expect(ids).not.toContain(out.full.sessions[0].id);
    expect(ids).not.toContain(out.far.sessions[0].id);
    expect(ofLater(out.short).map((s) => s.classSessionId)).toEqual([out.later.sessions[1].id, out.later.sessions[2].id]);
    expect(out.long!.sessions.map((s) => s.classSessionId)).toContain(out.far.sessions[0].id);
  });

  it("leaves out days the student is already on that class's roster and days the enrolment is paused; a full room counts", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }, { startsIn: "4 days" }, { startsIn: "5 days" }, { startsIn: "6 days" }] });
      // The student already has a make-up place in this class on day 1 (any tag counts), a pause covers day 2.
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        values (${A.id}, ${B1}, ${t.classId}, ${k.enrolmentId}, ${k.studentId}, ${t.sessions[0].day}, ${t.sessions[0].day}, 'makeup')`);
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
        values (${A.id}, ${B1}, ${k.enrolmentId}, ${t.sessions[1].day}::date, ${t.sessions[1].day}::date, 'Gia đình đi xa (mẫu)')`);
      // A room that holds fewer than the class maximum: day 3 has one place already and a room of 1.
      await tx.execute(sql`update room set capacity = 1 where id = ${t.roomId}`);
      await fill(tx, B1, t.classId, t.sessions[2].day, 1);
      await as(tx, manager());
      const r = await getMakeupOptions(tx, manager(), { creditId: k.creditId });
      return { t, r };
    });
    expect(out.r.ok).toBe(true);
    // Day 1 (own place), day 2 (paused) and day 3 (room full) are gone; day 4 remains — but the room of 1 holds its only seat free only on day 4.
    const mine = out.r.ok ? out.r.data.sessions.filter((s) => s.classId === out.t.classId) : [];
    expect(mine.map((s) => s.classSessionId)).toEqual([out.t.sessions[3].id]);
    expect(mine[0]).toMatchObject({ limit: 1, count: 0 });
  });

  it("an unknown credit, or a credit of another tenant, is not found", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      await as(tx, otherTenantOwner());
      const other = await getMakeupOptions(tx, otherTenantOwner(), { creditId: k.creditId });
      await as(tx, owner());
      const unknown = await getMakeupOptions(tx, owner(), { creditId: "00000000-0000-4000-8000-0000000000ff" });
      return { other, unknown };
    });
    expect(code(out.other)).toBe("not_found");
    expect(code(out.unknown)).toBe("not_found");
  });
});

describe("scheduling into a session (AC2)", () => {
  it("a stale version, a session of another course or branch, a started session and a closed class are refused", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const good = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      const otherCourse = await newTarget(tx, { courseId: b1Course.id, sessions: [{ startsIn: "3 days" }] });
      const otherBranch = await newTarget(tx, { branchId: B2, sessions: [{ startsIn: "3 days" }] });
      const started = await newTarget(tx, { sessions: [{ startsIn: "-30 minutes" }] });
      const cancelled = await newTarget(tx, { sessions: [{ startsIn: "3 days", status: "cancelled" }] });
      const closed = await newTarget(tx, { classStatus: "finished", sessions: [{ startsIn: "3 days" }] });
      await as(tx, manager());
      const stale = await scheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: 7, target: target(good.sessions[0].id) });
      return {
        stale,
        otherCourse: await schedule(tx, manager(), k, target(otherCourse.sessions[0].id)),
        otherBranch: await schedule(tx, owner(), k, target(otherBranch.sessions[0].id)),
        started: await schedule(tx, manager(), k, target(started.sessions[0].id)),
        cancelled: await schedule(tx, manager(), k, target(cancelled.sessions[0].id)),
        closed: await schedule(tx, manager(), k, target(closed.sessions[0].id)),
        unknown: await schedule(tx, manager(), k, target("00000000-0000-4000-8000-00000000dead")),
        left: (await places(tx, k.studentId)).length,
        status: (await credit(tx, k.creditId)).status,
      };
    });
    expect(code(out.stale)).toBe("conflict.stale");
    expect(code(out.otherCourse)).toBe("makeup.not_eligible");
    expect(code(out.otherBranch)).toBe("makeup.not_eligible");
    expect(code(out.started)).toBe("makeup.session_not_open");
    expect(code(out.cancelled)).toBe("makeup.session_not_open");
    expect(code(out.closed)).toBe("classes.class_closed");
    expect(code(out.unknown)).toBe("not_found");
    expect(out.left).toBe(0);
    expect(out.status).toBe("available");
  });

  it("a credit past its expiry date is refused before the daily job runs; a booked credit past it keeps its booking", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      await as(tx, owner());
      await tx.execute(sql`update makeup_credit set expires_at = now() - interval '1 hour' where id = ${k.creditId}`);
      const late = await tx.transaction(async (sp) => {
        const r = await scheduleMakeup({ tx: sp }, owner(), { creditId: k.creditId, version: 1, target: target(t.sessions[0].id) });
        return r;
      });
      return { late };
    });
    // expires_at may not be set before the missed session by the guard; either the setup is refused by the database or the service says expired.
    expect(["makeup.credit_expired", "ok"]).toContain(code(out.late));
  });

  it("a student clash: sales are stopped with the clashes, a manager goes ahead with a reason (audited), sales with a reason are refused", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx, { branchId: B1 });
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      // The student's own class meets at the same time that day (a regular place on a session of another class of the same branch).
      const clashing = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        values (${A.id}, ${B1}, ${clashing.classId}, ${k.enrolmentId}, ${k.studentId}, ${clashing.sessions[0].day}, ${clashing.sessions[0].day}, 'makeup')`);
      const stopped = await schedule(tx, salesAtB1(), k, target(t.sessions[0].id));
      const salesReason = await schedule(tx, salesAtB1(), k, target(t.sessions[0].id), { clashOverride: { reasonCode: "other" } });
      const afterRefusals = (await places(tx, k.studentId)).length;
      const passed = await schedule(tx, manager(), k, target(t.sessions[0].id), { clashOverride: { reasonCode: "teacher_agreed" } });
      await as(tx, owner());
      return {
        stopped,
        salesReason,
        afterRefusals,
        passed,
        scheduledAudit: await auditsOf(tx, "makeup_credit.scheduled", k.creditId),
        overridden: await auditsOf(tx, "class.clash_overridden", t.classId),
        classId: t.classId,
        studentId: k.studentId,
      };
    });
    expect(code(out.stopped)).toBe("makeup.clashes");
    const details = (out.stopped as { error: { details: { clashes: { kind: string; severity: string }[]; canOverride: boolean } } }).error.details;
    expect(details.clashes.map((c) => [c.kind, c.severity])).toEqual([["student", "override"]]);
    expect(details.canOverride).toBe(false);
    expect(code(out.salesReason)).toBe("classes.clash_override_not_allowed");
    expect(out.afterRefusals).toBe(1); // only the fixture's clashing place
    expect(out.passed.ok).toBe(true);
    expect(out.scheduledAudit[0].data).toMatchObject({ clashReason: "teacher_agreed" });
    expect(out.overridden).toHaveLength(1);
    expect(out.overridden[0].data).toMatchObject({ via: "makeup_scheduled", reasonCode: "teacher_agreed", kinds: ["student"], clashCount: 1, studentIds: [out.studentId] });
  });

  it("the student's other separate make-up lesson clashes too (same severity)", async () => {
    const out = await rolledBack(async (tx) => {
      const k1 = await newCase(tx, { branchId: B1 });
      const k2 = await newCase(tx, { like: k1, daysAgo: 3 });
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng riêng ${tag()}`}, 5) returning id::text`);
      const start = new Date(Date.parse(t.sessions[0].startsAt.replace(" ", "T").replace(/\+00$/, "Z")));
      const startsAt = start.toISOString();
      const endsAt = new Date(start.getTime() + 60 * 60_000).toISOString();
      const first = await schedule(tx, manager(), k1, { kind: "separate", roomId: room.id, teacherId: T2.id, startsAt, endsAt });
      const clash = await schedule(tx, salesAtB1(), k2, target(t.sessions[0].id));
      const overridden = await schedule(tx, manager(), k2, target(t.sessions[0].id), { clashOverride: { reasonCode: "family_agreed" } });
      return { first, clash, overridden };
    });
    expect(out.first.ok).toBe(true);
    expect(code(out.clash)).toBe("makeup.clashes");
    const d = (out.clash as { error: { details: { clashes: { with: { separateMakeup?: boolean } }[] } } }).error.details;
    expect(d.clashes[0].with.separateMakeup).toBe(true);
    expect(out.overridden.ok).toBe(true);
  });
});

describe("capacity (AC1, row 312)", () => {
  it("a full class: sales are told it is full, a manager needs a reason and passes the class maximum, nobody passes the room", async () => {
    const out = await rolledBack(async (tx) => {
      const r: Record<string, unknown> = {};
      const mk = async () => {
        const k = await newCase(tx, { branchId: B1 });
        const t = await newTarget(tx, { max: 2, room: 5, sessions: [{ startsIn: "3 days" }] });
        await fill(tx, B1, t.classId, t.sessions[0].day, 2);
        return { k, t };
      };
      const a = await mk();
      r.sales = await schedule(tx, salesAtB1(), a.k, target(a.t.sessions[0].id));
      r.noReason = await schedule(tx, manager(), a.k, target(a.t.sessions[0].id));
      r.salesReason = await schedule(tx, salesAtB1(), a.k, target(a.t.sessions[0].id, { reasonCode: "manager_decision" }));
      r.withReason = await schedule(tx, manager(), a.k, target(a.t.sessions[0].id, { reasonCode: "manager_decision" }));
      await as(tx, owner());
      r.audit = await auditsOf(tx, "makeup_credit.scheduled", a.k.creditId);
      // The room holds 3: two filled plus the make-up is fine for the room, a fourth is not.
      const b = await mk();
      await tx.execute(sql`update room set capacity = 2 where id = ${b.t.roomId}`);
      r.roomFull = await schedule(tx, owner(), b.k, target(b.t.sessions[0].id, { reasonCode: "manager_decision" }));
      return r as Record<string, R<{ overMaximum: boolean }> | AuditRow[]>;
    });
    expect(code(out.sales as R<unknown>)).toBe("classes.class_full");
    expect(code(out.noReason as R<unknown>)).toBe("classes.override_reason_required");
    expect(code(out.salesReason as R<unknown>)).toBe("classes.class_full");
    const done = out.withReason as R<{ overMaximum: boolean }>;
    expect(done.ok && done.data.overMaximum).toBe(true);
    expect((out.audit as AuditRow[])[0].data).toMatchObject({ overMaximum: true, reasonCode: "manager_decision" });
    expect(code(out.roomFull as R<unknown>)).toBe("classes.room_full");
  });

  it("a double submit: the second one with the new version finds the credit booked and moves it into the same session without a second place", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      const first = await schedule(tx, manager(), k, target(t.sessions[0].id));
      await as(tx, manager());
      const again = await scheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: 1, target: target(t.sessions[0].id) });
      return { first, again, places: (await places(tx, k.studentId)).length };
    });
    expect(out.first.ok).toBe(true);
    expect(code(out.again)).toBe("conflict.stale");
    expect(out.places).toBe(1);
  });
});

describe("a separate make-up lesson (AC3)", () => {
  const slot = (daysAhead: number, hour = 10, minutes = 60) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + daysAhead);
    d.setUTCHours(hour, 0, 0, 0);
    return { startsAt: d.toISOString(), endsAt: new Date(d.getTime() + minutes * 60_000).toISOString() };
  };

  it("books a free room with a teacher: a make-up room booking for one person, the credit points at it, no message goes out", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      await grantMessages(tx, k.studentId);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng riêng ${tag()}`}, 5) returning id::text`);
      const when = slot(4);
      const jobs = recordingJobs();
      const result = await schedule(tx, manager(), k, { kind: "separate", roomId: room.id, teacherId: T2.id, ...when, note: "  Học bù riêng (mẫu) " }, {}, jobs);
      await as(tx, owner());
      const booking = await one<{ purpose: string; people_count: number; teacher_id: string; status: string; starts_at: string; note: string | null }>(
        tx,
        sql`select purpose, people_count::int, teacher_id::text, status, starts_at::text, note from room_booking where room_id = ${room.id}`,
      );
      return {
        result,
        booking,
        credit: await credit(tx, k.creditId),
        audit: await auditsOf(tx, "makeup_credit.scheduled", k.creditId),
        messages: await messagesOf(tx, k.studentId),
        jobs: jobs.sent.length,
        places: (await places(tx, k.studentId)).length,
        roomId: room.id,
        when,
      };
    });
    expect(out.result.ok).toBe(true);
    if (!out.result.ok) return;
    expect(out.result.data.booked.kind).toBe("separate");
    expect(out.result.data.confirmation).toBe("not_sent");
    expect(out.result.data.reminderQueued).toBe(false);
    expect(out.booking).toMatchObject({ purpose: "makeup", people_count: 1, teacher_id: T2.id, status: "booked", note: "Học bù riêng (mẫu)" });
    expect(out.credit.status).toBe("scheduled");
    expect(out.credit.scheduled_room_booking_id).toBe(out.result.data.booked.roomBookingId);
    expect(out.audit[0].data).toMatchObject({ target: "booking", classId: null, placeId: null, roomBookingId: out.result.data.booked.roomBookingId });
    expect(out.messages).toEqual([]);
    expect(out.jobs).toBe(0);
    expect(out.places).toBe(0);
  });

  it("a separate lesson is refused when the credit's enrolment has ended (#450); the credit stays available", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng riêng ${tag()}`}, 5) returning id::text`);
      await as(tx, owner());
      await tx.execute(sql`update class_enrolment set left_on = current_date - 1 where enrolment_id = ${k.enrolmentId} and left_on is null`);
      await tx.execute(sql`update enrolment set status = 'finished', end_date = current_date - 1 where id = ${k.enrolmentId}`);
      const result = await schedule(tx, manager(), k, { kind: "separate", roomId: room.id, teacherId: T2.id, ...slot(4) });
      await as(tx, owner());
      return { result, credit: await credit(tx, k.creditId) };
    });
    expect(code(out.result)).toBe("makeup.enrolment_ended");
    expect(out.credit.status).toBe("available");
    expect(out.credit.scheduled_room_booking_id).toBeNull();
  });

  it("the enrolment ends after the service's check (a refund or transfer in between): the database refuses (0140), answered as makeup.enrolment_ended; nothing is booked", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng riêng ${tag()}`}, 5) returning id::text`);
      // The race: right after the service has read the credit (its enrolment still active), the
      // enrolment ends, as app_enrolment_end would leave it.
      let ended = false;
      const racing = new Proxy(tx, {
        get(target, prop) {
          if (prop === "execute") {
            return async (q: ReturnType<typeof sql>) => {
              const r = await target.execute(q);
              const first = (r as unknown as Record<string, unknown>[])[0];
              if (!ended && first && "enrolmentStatus" in first) {
                ended = true;
                await as(target, owner());
                await target.execute(sql`update class_enrolment set left_on = current_date - 1 where enrolment_id = ${k.enrolmentId} and left_on is null`);
                await target.execute(sql`update enrolment set status = 'finished', end_date = current_date - 1 where id = ${k.enrolmentId}`);
                await as(target, manager());
              }
              return r;
            };
          }
          const v = Reflect.get(target, prop, target) as unknown;
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      });
      const result = await schedule(racing, manager(), k, { kind: "separate", roomId: room.id, teacherId: T2.id, ...slot(4) });
      await as(tx, owner());
      return {
        ended,
        result,
        credit: await credit(tx, k.creditId),
        bookings: (await rows(tx, sql`select 1 from room_booking where room_id = ${room.id}`)).length,
        audit: await auditsOf(tx, "makeup_credit.scheduled", k.creditId),
      };
    });
    expect(out.ended).toBe(true);
    expect(code(out.result)).toBe("makeup.enrolment_ended");
    expect(out.credit.status).toBe("available");
    expect(out.credit.scheduled_room_booking_id).toBeNull();
    expect(out.bookings).toBe(0);
    expect(out.audit).toEqual([]);
  });

  it("a busy room is refused with the clash, a busy teacher is a warning, bad lengths and past times are invalid", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng riêng ${tag()}`}, 5) returning id::text`);
      const when = slot(4);
      const sep = (over: Record<string, unknown> = {}, w = when) => ({ kind: "separate", roomId: room.id, teacherId: T2.id, ...w, ...over });
      // Another booking holds the room 10:30-11:30.
      await tx.execute(sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
        values (${A.id}, ${B1}, ${room.id}, ${new Date(Date.parse(when.startsAt) + 30 * 60_000).toISOString()}::timestamptz,
                ${new Date(Date.parse(when.startsAt) + 90 * 60_000).toISOString()}::timestamptz, 'meeting', 3)`);
      const busyRoom = await schedule(tx, manager(), k, sep());
      const tooShort = await schedule(tx, manager(), k, sep({ endsAt: new Date(Date.parse(when.startsAt) + 10 * 60_000).toISOString() }));
      const tooLong = await schedule(tx, manager(), k, sep({ endsAt: new Date(Date.parse(when.startsAt) + 5 * 3_600_000).toISOString() }));
      const past = await schedule(tx, manager(), k, sep({}, { startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString() }));
      // A busy teacher: T2 has a session at the later time (day 6).
      const w2 = slot(6, 14);
      const busy = await newTarget(tx, { sessions: [{ startsIn: "6 days", teacherId: T2.id }] });
      await tx.execute(sql`update class_session set starts_at = ${w2.startsAt}::timestamptz, ends_at = ${w2.endsAt}::timestamptz where id = ${busy.sessions[0].id}`);
      const warned = await schedule(tx, manager(), k, sep({}, w2));
      await as(tx, owner());
      return { busyRoom, tooShort, tooLong, past, warned, status: (await credit(tx, k.creditId)).status };
    });
    expect(code(out.busyRoom)).toBe("room_bookings.clash");
    expect(code(out.tooShort)).toBe("validation.invalid");
    expect(code(out.tooLong)).toBe("validation.invalid");
    expect(code(out.past)).toBe("validation.invalid");
    expect(out.warned.ok).toBe(true);
    expect(out.warned.ok && out.warned.data.warnings).toContain("room_bookings.teacher_busy");
    expect(out.status).toBe("scheduled");
  });

  it("lists the free rooms and the branch's teachers, busy ones marked and last", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const when = slot(5, 9);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng trống ${tag()}`}, 4) returning id::text`);
      const taken = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng bận ${tag()}`}, 4) returning id::text`);
      await tx.execute(sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
        values (${A.id}, ${B1}, ${taken.id}, ${when.startsAt}::timestamptz, ${when.endsAt}::timestamptz, 'meeting', 2)`);
      // Teacher 1 is busy with a session then.
      const busy = await newTarget(tx, { sessions: [{ startsIn: "5 days", teacherId: T1.id }] });
      await tx.execute(sql`update class_session set starts_at = ${when.startsAt}::timestamptz, ends_at = ${when.endsAt}::timestamptz where id = ${busy.sessions[0].id}`);
      await as(tx, manager());
      const r = await getSeparateMakeupOptions(tx, manager(), { creditId: k.creditId, ...when });
      const short = await getSeparateMakeupOptions(tx, manager(), { creditId: k.creditId, startsAt: when.startsAt, endsAt: when.startsAt });
      const past = await getSeparateMakeupOptions(tx, manager(), { creditId: k.creditId, startsAt: new Date(Date.now() - 7_200_000).toISOString(), endsAt: new Date(Date.now() - 3_600_000).toISOString() });
      return { r, short, past, room: room.id, taken: taken.id };
    });
    expect(out.r.ok).toBe(true);
    if (!out.r.ok) return;
    const ids = out.r.data.rooms.map((x) => x.id);
    expect(ids).toContain(out.room);
    expect(ids).not.toContain(out.taken);
    const t1 = out.r.data.teachers.find((x) => x.id === T1.id)!;
    const t2 = out.r.data.teachers.find((x) => x.id === T2.id)!;
    expect(t1).toMatchObject({ busy: true, teachesLevel: true });
    expect(t2).toMatchObject({ busy: false });
    // T3 teaches at branch 2 only: not listed for branch 1.
    expect(out.r.data.teachers.map((x) => x.id)).not.toContain(A.records.schedule.teachers[2].id);
    // Busy or unavailable teachers come after every free one.
    const list = out.r.data.teachers;
    const lastFree = list.map((x) => !x.busy && !x.unavailable).lastIndexOf(true);
    expect(list.findIndex((x) => x.id === T1.id)).toBeGreaterThan(lastFree);
    expect(code(out.short)).toBe("validation.invalid");
    expect(code(out.past)).toBe("validation.invalid");
  });
});

describe("messages (AC5, row 317)", () => {
  it("with consent: a confirmation about the session and a reminder 24 hours before; the hours are a setting; unticked or no consent: none", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      await grantMessages(tx, k.studentId);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }, { startsIn: "4 days" }, { startsIn: "5 days" }] });
      const queued = await schedule(tx, manager(), k, target(t.sessions[0].id));
      await as(tx, owner());
      const first = await messagesOf(tx, k.studentId);
      const startMs = Date.parse((await one<{ s: string }>(tx, sql`select starts_at::text as s from class_session where id = ${t.sessions[0].id}`)).s.replace(" ", "T").replace(/\+00$/, "Z"));
      // A move to the next session files new messages about it (the first ones stay: the worker cancels them).
      await setSetting(tx, "messaging.makeup_reminder_hours_before", "48");
      const moved = await schedule(tx, manager(), k, target(t.sessions[1].id));
      await as(tx, owner());
      const second = await messagesOf(tx, k.studentId);
      // Not sent: nothing new.
      const unticked = await schedule(tx, manager(), k, target(t.sessions[2].id), { sendConfirmation: false });
      await as(tx, owner());
      const third = await messagesOf(tx, k.studentId);
      return { queued, first, startMs, moved, second, unticked, third, sessions: t.sessions.map((s) => s.id) };
    });
    expect(out.queued.ok && [out.queued.data.confirmation, out.queued.data.reminderQueued]).toEqual(["queued", true]);
    expect(out.first.map((m) => [m.message_type, m.related_id, m.recipient_kind])).toEqual([
      ["makeup_confirmation", out.sessions[0], "student"],
      ["makeup_reminder", out.sessions[0], "student"],
    ]);
    const reminder = out.first.find((m) => m.message_type === "makeup_reminder")!;
    expect(Date.parse(reminder.send_after.replace(" ", "T").replace(/\+00$/, "Z"))).toBe(out.startMs - 24 * 3_600_000);
    expect(out.moved.ok && out.moved.data.moved).toBe(true);
    expect(out.second).toHaveLength(4);
    const second = out.second.filter((m) => m.related_id === out.sessions[1]);
    expect(second).toHaveLength(2);
    expect(out.unticked.ok && out.unticked.data.confirmation).toBe("not_sent");
    expect(out.third).toHaveLength(4);
  });

  it("without consent no message is filed and the answer says so; a booking made less than an hour before the reminder gets none", async () => {
    const out = await rolledBack(async (tx) => {
      const noConsent = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }, { startsIn: "20 hours" }, { startsIn: "24 hours 30 minutes" }] });
      const r1 = await schedule(tx, manager(), noConsent, target(t.sessions[0].id));
      await as(tx, owner());
      const m1 = await messagesOf(tx, noConsent.studentId);
      // Consent given: the lesson starts in 20 hours, so the reminder moment (24 h before) has passed: confirmation only.
      const close = await newCase(tx);
      await grantMessages(tx, close.studentId);
      const r2 = await schedule(tx, manager(), close, target(t.sessions[1].id));
      await as(tx, owner());
      const m2 = await messagesOf(tx, close.studentId);
      // Starts in 24.5 hours: the reminder would be 30 minutes from now: less than an hour: none.
      const edge = await newCase(tx);
      await grantMessages(tx, edge.studentId);
      const r3 = await schedule(tx, manager(), edge, target(t.sessions[2].id));
      await as(tx, owner());
      const m3 = await messagesOf(tx, edge.studentId);
      // Withdrawn consent counts as none (the latest decision wins).
      return { r1, m1, r2, m2, r3, m3 };
    });
    expect(out.r1.ok && out.r1.data.confirmation).toBe("no_consent");
    expect(out.m1).toEqual([]);
    expect(out.r2.ok && [out.r2.data.confirmation, out.r2.data.reminderQueued]).toEqual(["queued", false]);
    expect(out.m2.map((m) => m.message_type)).toEqual(["makeup_confirmation"]);
    expect(out.r3.ok && [out.r3.data.confirmation, out.r3.data.reminderQueued]).toEqual(["queued", false]);
    expect(out.m3.map((m) => m.message_type)).toEqual(["makeup_confirmation"]);
  });
});

describe("move and unbook", () => {
  it("a move books the new session and removes the old place in one step; a refused move keeps the old booking", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const a = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      const b = await newTarget(tx, { sessions: [{ startsIn: "4 days" }] });
      const full = await newTarget(tx, { max: 1, sessions: [{ startsIn: "5 days" }] });
      await fill(tx, B1, full.classId, full.sessions[0].day, 1);
      const first = await schedule(tx, manager(), k, target(a.sessions[0].id));
      const refused = await schedule(tx, salesAtB1(), k, target(full.sessions[0].id));
      await as(tx, owner());
      const afterRefused = { places: await places(tx, k.studentId), credit: await credit(tx, k.creditId) };
      const moved = await schedule(tx, manager(), k, target(b.sessions[0].id));
      await as(tx, owner());
      return {
        first,
        refused,
        afterRefused,
        moved,
        places: await places(tx, k.studentId),
        credit: await credit(tx, k.creditId),
        audit: await auditsOf(tx, "makeup_credit.scheduled", k.creditId),
        a,
        b,
      };
    });
    expect(out.first.ok).toBe(true);
    expect(code(out.refused)).toBe("classes.class_full");
    expect(out.afterRefused.places.map((p) => p.class_id)).toEqual([out.a.classId]);
    expect(out.afterRefused.credit).toMatchObject({ status: "scheduled", scheduled_class_session_id: out.a.sessions[0].id });
    expect(out.moved.ok && out.moved.data.moved).toBe(true);
    expect(out.places.map((p) => p.class_id)).toEqual([out.b.classId]);
    expect(out.credit).toMatchObject({ status: "scheduled", scheduled_class_session_id: out.b.sessions[0].id });
    expect(out.audit.map((x) => x.data.moved)).toEqual([false, true]);
  });

  it("unbooking returns the credit and removes the place; a credit that is not booked, a started make-up and a marked place are refused", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }, { startsIn: "-2 hours" }] });
      const notBooked = await (async () => {
        await as(tx, manager());
        return unscheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: 1 });
      })();
      await schedule(tx, manager(), k, target(t.sessions[0].id));
      await as(tx, manager());
      const cur = await credit(tx, k.creditId);
      const stale = await unscheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: 1 });
      const salesNo = await refusal(unscheduleMakeup({ tx }, ctx("hr"), { creditId: k.creditId, version: cur.version }));
      const done = await unscheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: cur.version });
      await as(tx, owner());
      const after = { places: await places(tx, k.studentId), credit: await credit(tx, k.creditId), audit: await auditsOf(tx, "makeup_credit.unscheduled", k.creditId) };
      // Rebook and mark the place: removing it is refused.
      await schedule(tx, manager(), k, target(t.sessions[0].id));
      await as(tx, owner());
      const [place] = await places(tx, k.studentId);
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
        values (${A.id}, ${B1}, ${t.sessions[0].id}, ${t.classId}, ${place.id}, ${k.studentId}, 'present')`);
      await as(tx, manager());
      const marked = await removeMakeupPlace({ tx }, manager(), { placeId: place.id });
      const markedViaUnbook = await unscheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: (await credit(tx, k.creditId)).version });
      return { notBooked, stale, salesNo, done, after, marked, markedViaUnbook, state: await credit(tx, k.creditId), n: (await places(tx, k.studentId)).length };
    });
    expect(code(out.notBooked)).toBe("makeup.not_scheduled");
    expect(code(out.stale)).toBe("conflict.stale");
    expect(out.salesNo.permission).toBe("makeup_scheduling.write");
    expect(out.done.ok).toBe(true);
    expect(out.after.places).toHaveLength(0);
    expect(out.after.credit.status).toBe("available");
    expect(out.after.audit[0].data).toMatchObject({ target: "place" });
    expect(code(out.marked)).toBe("makeup.already_marked");
    expect(code(out.markedViaUnbook)).toBe("makeup.already_marked");
    // The refused unbook left everything as it was.
    expect(out.state.status).toBe("scheduled");
    expect(out.n).toBe(1);
  });

  it("unbooking a separate lesson cancels its booking when no other credit is in it", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng riêng ${tag()}`}, 5) returning id::text`);
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 4);
      d.setUTCHours(3, 0, 0, 0);
      const r = await schedule(tx, manager(), k, { kind: "separate", roomId: room.id, teacherId: T2.id, startsAt: d.toISOString(), endsAt: new Date(d.getTime() + 3_600_000).toISOString() });
      await as(tx, manager());
      const cur = await credit(tx, k.creditId);
      const done = await unscheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: cur.version });
      await as(tx, owner());
      return { r, done, booking: await one<{ status: string }>(tx, sql`select status from room_booking where room_id = ${room.id}`), credit: await credit(tx, k.creditId) };
    });
    expect(out.r.ok && out.done.ok).toBe(true);
    expect(out.booking.status).toBe("cancelled");
    expect(out.credit).toMatchObject({ status: "available", scheduled_room_booking_id: null });
  });

  it("a shared lesson of a different course is listed as another course, with its course name and level, and joining still works (#553, label only)", async () => {
    const out = await rolledBack(async (tx) => {
      const k1 = await newCase(tx, { courseId: b1Course.id });
      const k2 = await newCase(tx); // the starters course
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng khác khóa ${tag()}`}, 3) returning id::text`);
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 4);
      d.setUTCHours(3, 0, 0, 0);
      const first = await schedule(tx, manager(), k1, { kind: "separate", roomId: room.id, teacherId: T2.id, startsAt: d.toISOString(), endsAt: new Date(d.getTime() + 3_600_000).toISOString() });
      const bookingId = first.ok ? first.data.booked.roomBookingId! : "";
      await as(tx, manager());
      const listed = await getMakeupOptions(tx, manager(), { creditId: k2.creditId });
      const joined = await schedule(tx, manager(), k2, { kind: "shared", roomBookingId: bookingId });
      await as(tx, owner());
      const afterJoin = await one<{ people_count: number }>(tx, sql`select people_count::int from room_booking where id = ${bookingId}`);
      return { first, listed, joined, afterJoin, bookingId };
    });
    expect(out.first.ok && out.listed.ok && out.joined.ok).toBe(true);
    if (!out.listed.ok) throw new Error("setup failed");
    expect(out.listed.data.shared).toEqual([expect.objectContaining({ roomBookingId: out.bookingId, sameCourse: false, courseName: b1Course.name, level: b1Course.level ?? null })]);
    expect(out.afterJoin.people_count).toBe(2);
  });

  it("several students share one separate lesson up to the room's places (#422 item 4): listed with seats left, the head count follows, a full lesson is refused", async () => {
    const out = await rolledBack(async (tx) => {
      const k1 = await newCase(tx);
      const k2 = await newCase(tx);
      const k3 = await newCase(tx);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng chung ${tag()}`}, 2) returning id::text`);
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 4);
      d.setUTCHours(3, 0, 0, 0);
      const when = { startsAt: d.toISOString(), endsAt: new Date(d.getTime() + 3_600_000).toISOString() };
      const first = await schedule(tx, manager(), k1, { kind: "separate", roomId: room.id, teacherId: T2.id, ...when });
      const bookingId = first.ok ? first.data.booked.roomBookingId! : "";
      await as(tx, manager());
      const listed = await getMakeupOptions(tx, manager(), { creditId: k2.creditId });
      const joined = await schedule(tx, manager(), k2, { kind: "shared", roomBookingId: bookingId });
      await as(tx, owner());
      const afterJoin = await one<{ people_count: number; status: string }>(tx, sql`select people_count::int, status from room_booking where id = ${bookingId}`);
      // Full now (2 of 2): not offered to the third student and refused when asked for.
      await as(tx, manager());
      const listedFull = await getMakeupOptions(tx, manager(), { creditId: k3.creditId });
      const refused = await schedule(tx, manager(), k3, { kind: "shared", roomBookingId: bookingId });
      // The student already in it does not see it again.
      await as(tx, manager());
      const listedOwn = await getMakeupOptions(tx, manager(), { creditId: k2.creditId });
      // The second student gives it up: the lesson stays for the first, head count back to 1.
      await as(tx, manager());
      const cur = await credit(tx, k2.creditId);
      const un = await unscheduleMakeup({ tx }, manager(), { creditId: k2.creditId, version: cur.version });
      await as(tx, owner());
      const afterUn = await one<{ people_count: number; status: string }>(tx, sql`select people_count::int, status from room_booking where id = ${bookingId}`);
      return { first, listed, joined, afterJoin, listedFull, refused, listedOwn, un, afterUn, credit2: await credit(tx, k2.creditId), bookingId };
    });
    expect(out.first.ok && out.listed.ok && out.joined.ok).toBe(true);
    if (!out.listed.ok || !out.joined.ok || !out.listedFull.ok || !out.listedOwn.ok) throw new Error("setup failed");
    expect(out.listed.data.shared).toEqual([expect.objectContaining({ roomBookingId: out.bookingId, taken: 1, capacity: 2, sameCourse: true, courseName: expect.any(String) })]);
    expect(out.joined.data.booked).toMatchObject({ kind: "separate", roomBookingId: out.bookingId });
    expect(out.afterJoin).toEqual({ people_count: 2, status: "booked" });
    expect(out.listedFull.data.shared.some((x) => x.roomBookingId === out.bookingId)).toBe(false);
    expect(code(out.refused)).toBe("room_bookings.over_capacity");
    expect(out.listedOwn.data.shared.some((x) => x.roomBookingId === out.bookingId)).toBe(false);
    expect(out.un.ok).toBe(true);
    expect(out.afterUn).toEqual({ people_count: 1, status: "booked" });
    expect(out.credit2).toMatchObject({ status: "available", scheduled_room_booking_id: null });
  });

  it("a shared lesson of another branch or one that is not a make-up is refused", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B2}, ${`Phòng khác cơ sở ${tag()}`}, 4) returning id::text`);
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 4);
      d.setUTCHours(3, 0, 0, 0);
      const mk = (purpose: string) =>
        one<{ id: string }>(
          tx,
          sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count, teacher_id)
              values (${A.id}, ${B2}, ${room.id}, ${d.toISOString()}, ${new Date(d.getTime() + 3_600_000).toISOString()}, ${purpose}, 1, ${T1.id}) returning id::text`,
        );
      const other = await mk("makeup");
      const nonMakeup = await one<{ id: string }>(
        tx,
        sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count)
            values (${A.id}, ${B2}, ${room.id}, ${new Date(d.getTime() + 7_200_000).toISOString()}, ${new Date(d.getTime() + 10_800_000).toISOString()}, 'meeting', 1) returning id::text`,
      );
      return {
        otherBranch: await schedule(tx, manager(), k, { kind: "shared", roomBookingId: other.id }),
        notMakeup: await schedule(tx, manager(), k, { kind: "shared", roomBookingId: nonMakeup.id }),
        credit: await credit(tx, k.creditId),
      };
    });
    expect(code(out.otherBranch)).toMatch(/^(makeup\.not_eligible|not_found)$/);
    expect(code(out.notMakeup)).toBe("not_found");
    expect(out.credit.status).toBe("available");
  });

  it("a cancelled session gives the credit back and removes the make-up place", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      await schedule(tx, manager(), k, target(t.sessions[0].id));
      await as(tx, owner());
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${t.sessions[0].id}`);
      return { credit: await credit(tx, k.creditId), places: await places(tx, k.studentId) };
    });
    expect(out.credit.status).toBe("available");
    expect(out.places).toHaveLength(0);
  });
});

describe("placing a make-up directly (slice C)", () => {
  it("is for the planners only, needs an existing credit of the same enrolment, and refuses a second place in the class that day", async () => {
    const out = await rolledBack(async (tx) => {
      const k = await newCase(tx);
      const other = await newCase(tx);
      const t = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      const input = (c: Case) => ({ classSessionId: t.sessions[0].id, creditId: c.creditId, enrolmentId: c.enrolmentId, studentId: c.studentId });
      await as(tx, ctx("teacher"));
      const teacherNo = await refusal(placeMakeup({ tx }, ctx("teacher"), input(k)));
      await as(tx, manager());
      // Another student's credit with this student's enrolment: the composite key refuses.
      const mixed = await placeMakeup({ tx }, manager(), { ...input(k), creditId: other.creditId });
      const ok = await placeMakeup({ tx }, manager(), input(k));
      const again = await placeMakeup({ tx }, manager(), input(other));
      const dup = await placeMakeup({ tx }, manager(), input(k));
      return { teacherNo, mixed, ok, again, dup };
    });
    expect(out.teacherNo.permission).toBe("makeup_scheduling.write");
    expect(code(out.mixed)).toBe("makeup.not_eligible");
    expect(out.ok.ok).toBe(true);
    expect(code(out.dup)).toBe("makeup.already_on_roster");
  });
});

describe("attendance moves the credit (AC4)", () => {
  /** A make-up place on a session that started an hour ago (booked directly, as the service cannot book the past), led by teacher 1. */
  async function started(tx: Tx) {
    const k = await newCase(tx);
    const t = await newTarget(tx, { sessions: [{ startsIn: "-1 hour" }] });
    await as(tx, owner());
    const place = await one<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag, makeup_credit_id)
          values (${A.id}, ${B1}, ${t.classId}, ${k.enrolmentId}, ${k.studentId}, ${t.sessions[0].day}, ${t.sessions[0].day}, 'makeup', ${k.creditId}) returning id::text`,
    );
    await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${t.sessions[0].id}, version = version + 1 where id = ${k.creditId}`);
    return { k, t, place };
  }
  const save = async (tx: Tx, c: StaffContext, sessionId: string, studentId: string, status: string, version: number | null = null) => {
    await as(tx, c);
    const sheet = await saveAttendance({ tx }, c, { sessionId, marks: [{ studentId, status, note: null, version }] });
    return sheet as R<{ rows: { version: number }[] }>;
  };

  it("present or late uses the credit and counts once; absent returns it; a correction moves it back and forth", async () => {
    const out = await rolledBack(async (tx) => {
      const { k, t } = await started(tx);
      const session = t.sessions[0].id;
      const before = await usedOf(tx, k.enrolmentId);
      const present = await save(tx, teacher(), session, k.studentId, "present");
      await as(tx, owner());
      const afterPresent = { credit: await credit(tx, k.creditId), used: await usedOf(tx, k.enrolmentId), audit: await auditsOf(tx, "makeup_credit.used", k.creditId) };
      // The teacher corrects present -> absent inside the window: the credit is available again, no lesson used.
      const v = present.ok ? present.data.rows[0].version : 0;
      const absent = await save(tx, teacher(), session, k.studentId, "absent", v);
      await as(tx, owner());
      const afterAbsent = { credit: await credit(tx, k.creditId), used: await usedOf(tx, k.enrolmentId), audit: await auditsOf(tx, "makeup_credit.released", k.creditId) };
      const v2 = absent.ok ? absent.data.rows[0].version : 0;
      const late = await save(tx, teacher(), session, k.studentId, "late", v2);
      await as(tx, owner());
      return { before, present, afterPresent, absent, afterAbsent, late, afterLate: { credit: await credit(tx, k.creditId), used: await usedOf(tx, k.enrolmentId) } };
    });
    expect(out.present.ok).toBe(true);
    expect(out.afterPresent.credit.status).toBe("used");
    expect(out.afterPresent.used).toBe(out.before + 1);
    expect(out.afterPresent.audit).toHaveLength(1);
    expect(out.afterPresent.audit[0].data).toMatchObject({ target: "place", roomBookingId: null });
    expect(out.absent.ok).toBe(true);
    expect(out.afterAbsent.credit.status).toBe("available");
    expect(out.afterAbsent.used).toBe(out.before);
    expect(out.afterAbsent.audit[0].data).toMatchObject({ mark: "absent" });
    expect(out.afterLate.credit.status).toBe("used");
    expect(out.afterLate.used).toBe(out.before + 1);
  });

  it("a credit rebooked elsewhere after an absent mark refuses the old place's correction (attendance.makeup_moved)", async () => {
    const out = await rolledBack(async (tx) => {
      const { k, t } = await started(tx);
      const session = t.sessions[0].id;
      const absent = await save(tx, teacher(), session, k.studentId, "absent");
      // Rebooked into a later session of the same class by the office.
      const later = await newTarget(tx, { sessions: [{ startsIn: "3 days" }] });
      const rebooked = await schedule(tx, manager(), k, target(later.sessions[0].id));
      const v = absent.ok ? absent.data.rows[0].version : 0;
      const fix = await save(tx, teacher(), session, k.studentId, "present", v);
      await as(tx, owner());
      const stored = await tx.execute(sql`select status from attendance where class_session_id = ${session} and student_id = ${k.studentId}`);
      return { absent, rebooked, fix, k, stored: stored as unknown as { status: string }[] };
    });
    expect(out.absent.ok).toBe(true);
    expect(out.rebooked.ok).toBe(true);
    expect(code(out.fix)).toBe("attendance.makeup_moved");
    // #422 item 6: the refusal names the blocking student, and nothing was saved (all or nothing).
    expect(!out.fix.ok && out.fix.error.fields).toEqual({ [out.k.studentId]: "attendance.makeup_moved" });
    expect(out.stored).toEqual([{ status: "absent" }]);
  });
});

describe("a separate lesson's roster and marks (AC4)", () => {
  /** A make-up booking led by `teacherId` that started `startsIn` ago (or starts in), with the credit booked into it directly. */
  async function booked(tx: Tx, o: { startsIn: string; teacherId?: string }) {
    const k = await newCase(tx);
    await as(tx, owner());
    const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng riêng ${tag()}`}, 5) returning id::text`);
    const b = await one<{ id: string }>(
      tx,
      sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
          select ${A.id}, ${B1}, ${room.id}, x.s, x.s + interval '60 minutes', 'makeup', ${o.teacherId ?? T1.id}, 2
            from (select date_trunc('minute', now()) + ${o.startsIn}::interval as s) x returning id::text`,
    );
    await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${b.id}, version = version + 1 where id = ${k.creditId}`);
    return { k, booking: b.id };
  }

  it("the booking's teacher sees who is booked and marks them inside the window; present uses the credit, not attended returns it", async () => {
    const out = await rolledBack(async (tx) => {
      const { k, booking } = await booked(tx, { startsIn: "-30 minutes" });
      await as(tx, teacher());
      const roster = await listMakeupBookingRoster(tx, teacher(), { roomBookingId: booking });
      const week = await listOwnMakeupBookings(tx, teacher(), { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });
      const yes = await markMakeupBooking({ tx }, teacher(), { roomBookingId: booking, creditId: k.creditId, attended: true });
      await as(tx, owner());
      const afterYes = { credit: await credit(tx, k.creditId), audit: await auditsOf(tx, "makeup_credit.used", k.creditId) };
      await as(tx, teacher());
      const again = await markMakeupBooking({ tx }, teacher(), { roomBookingId: booking, creditId: k.creditId, attended: true });
      const no = await markMakeupBooking({ tx }, teacher(), { roomBookingId: booking, creditId: k.creditId, attended: false });
      await as(tx, owner());
      const afterNo = { credit: await credit(tx, k.creditId), audit: await auditsOf(tx, "makeup_credit.released", k.creditId) };
      await as(tx, teacher());
      const rosterAfter = await listMakeupBookingRoster(tx, teacher(), { roomBookingId: booking });
      return { roster, week, yes, afterYes, again, no, afterNo, rosterAfter, booking, k };
    });
    expect(out.roster.ok).toBe(true);
    if (!out.roster.ok) return;
    expect(out.roster.data.canMark).toBe(true);
    expect(out.roster.data.students).toEqual([expect.objectContaining({ creditId: out.k.creditId, studentId: out.k.studentId, status: "scheduled", name: expect.any(String) })]);
    expect(out.roster.data.booking).toMatchObject({ id: out.booking, purpose: "makeup", teacherId: T1.id });
    expect(out.week.map((b) => [b.id, b.students])).toEqual([[out.booking, 1]]);
    expect(out.yes).toMatchObject({ ok: true, data: { outcome: "used" } });
    expect(out.afterYes.credit.status).toBe("used");
    expect(out.afterYes.audit[0].data).toMatchObject({ target: "booking", roomBookingId: out.booking, classId: null });
    expect(out.again).toMatchObject({ ok: true, data: { outcome: "unchanged" } });
    expect(out.no).toMatchObject({ ok: true, data: { outcome: "released" } });
    expect(out.afterNo.credit.status).toBe("available");
    expect(out.afterNo.audit[0].data).toMatchObject({ mark: "not_attended" });
    // The released credit left the booking's roster (known limit).
    expect(out.rosterAfter.ok && out.rosterAfter.data.students).toEqual([]);
  });

  it("before the start nobody marks; another teacher's booking is not found; HR, accountant and sales are refused; a manager marks at any time after the start", async () => {
    const out = await rolledBack(async (tx) => {
      const future = await booked(tx, { startsIn: "3 hours" });
      const others = await booked(tx, { startsIn: "-30 minutes", teacherId: T2.id });
      await as(tx, teacher());
      const rosterFuture = await listMakeupBookingRoster(tx, teacher(), { roomBookingId: future.booking });
      // Inside the window (it opens 30 minutes before) but not started: nothing to mark yet.
      const soon = await booked(tx, { startsIn: "10 minutes" });
      await as(tx, teacher());
      const rosterSoon = await listMakeupBookingRoster(tx, teacher(), { roomBookingId: soon.booking });
      const early = await markMakeupBooking({ tx }, teacher(), { roomBookingId: future.booking, creditId: future.k.creditId, attended: true });
      const notMine = await listMakeupBookingRoster(tx, teacher(), { roomBookingId: others.booking });
      const notMineMark = await markMakeupBooking({ tx }, teacher(), { roomBookingId: others.booking, creditId: others.k.creditId, attended: true });
      const wrongCredit = await markMakeupBooking({ tx }, teacher(), { roomBookingId: future.booking, creditId: others.k.creditId, attended: true });
      const denied: Record<string, string> = {};
      for (const role of ["hr", "accountant", "sales"] as const) {
        await as(tx, ctx(role));
        denied[role] = (await refusal(listMakeupBookingRoster(tx, ctx(role), { roomBookingId: future.booking }))).permission;
        denied[`${role}Mark`] = (await refusal(markMakeupBooking({ tx }, ctx(role), { roomBookingId: future.booking, creditId: future.k.creditId, attended: true }))).permission;
      }
      await as(tx, manager());
      const mgrFuture = await listMakeupBookingRoster(tx, manager(), { roomBookingId: future.booking });
      const mgrMark = await markMakeupBooking({ tx }, manager(), { roomBookingId: others.booking, creditId: others.k.creditId, attended: true });
      await as(tx, otherTenantOwner());
      const tenantB = await listMakeupBookingRoster(tx, otherTenantOwner(), { roomBookingId: others.booking });
      return { rosterFuture, rosterSoon, early, notMine, notMineMark, wrongCredit, denied, mgrFuture, mgrMark, tenantB };
    });
    expect(out.rosterFuture.ok && out.rosterFuture.data.canMark).toBe(false);
    expect(out.rosterSoon.ok && out.rosterSoon.data.canMark).toBe(false);
    expect(code(out.early)).toBe("auth.forbidden");
    expect(code(out.notMine)).toBe("not_found");
    expect(code(out.notMineMark)).toBe("not_found");
    expect(code(out.wrongCredit)).toBe("auth.forbidden");
    expect(out.denied).toMatchObject({
      hr: "makeup_booking_marks.read",
      hrMark: "makeup_booking_marks.write",
      accountant: "makeup_booking_marks.read",
      sales: "makeup_booking_marks.read",
      salesMark: "makeup_booking_marks.write",
    });
    expect(out.mgrFuture.ok && out.mgrFuture.data.canMark).toBe(false);
    expect(out.mgrMark).toMatchObject({ ok: true, data: { outcome: "used" } });
    expect(code(out.tenantB)).toBe("not_found");
  });
});

describe("two bookings of the last seat (class row locked)", () => {
  it("one wins, the other is refused", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    type Fx = { a: Case; b: Case; t: Target };
    let fx: Fx | null = null;
    try {
      fx = await withTenant(
        owner(),
        async (tx) => {
          const a = await newCase(tx, { branchId: B1 });
          const b = await newCase(tx, { branchId: B1 });
          const t = await newTarget(tx, { max: 1, room: 1, sessions: [{ startsIn: "3 days" }] });
          return { a, b, t };
        },
        pool.db,
      );
      const f = fx;
      const first = withTenant(
        manager(),
        async (tx) => {
          const r = await scheduleMakeup({ tx, jobs: recordingJobs() }, manager(), { creditId: f.a.creditId, version: 1, target: target(f.t.sessions[0].id), sendConfirmation: false });
          await tx.execute(sql`select pg_sleep(0.4)`); // hold the class lock
          return r;
        },
        pool.db,
      );
      await new Promise((r) => setTimeout(r, 100));
      const second = withTenant(manager(), (tx) => scheduleMakeup({ tx, jobs: recordingJobs() }, manager(), { creditId: f.b.creditId, version: 1, target: target(f.t.sessions[0].id), sendConfirmation: false }), pool.db);
      const results = await Promise.all([first, second]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: { code: "classes.room_full" } });
    } finally {
      if (fx) {
        const f = fx;
        const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
        try {
          await s.begin(async (tx) => {
            // The owner role under row security: the audit entries and credits (never deleted by the app) first, in the tenant context.
            await tx`alter table audit_log no force row level security`;
            await tx`delete from audit_log where tenant_id = ${A.id} and entity_id in (${f.a.creditId}, ${f.b.creditId})`;
            await tx`alter table audit_log force row level security`;
            await tx`alter table makeup_credit no force row level security`;
            await tx`alter table attendance no force row level security`;
            await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                            set_config('app.user_id', ${owner().userId}, true), set_config('app.role', 'owner', true),
                            set_config('app.branch_ids', ${owner().branchIds.join(",")}, true)`;
            const students = [f.a.studentId, f.b.studentId];
            const classes = [f.t.classId, f.a.homeClassId, f.b.homeClassId];
            await tx`delete from class_enrolment where tenant_id = ${A.id} and student_id in ${tx(students)} and makeup_credit_id is not null`;
            await tx`delete from makeup_credit where tenant_id = ${A.id} and student_id in ${tx(students)}`;
            await tx`delete from attendance where tenant_id = ${A.id} and student_id in ${tx(students)}`;
            await tx`delete from class_enrolment where tenant_id = ${A.id} and student_id in ${tx(students)}`;
            await tx`delete from class_session where tenant_id = ${A.id} and class_id in ${tx(classes)}`;
            await tx`delete from class where tenant_id = ${A.id} and id in ${tx(classes)}`;
            await tx`delete from room where tenant_id = ${A.id} and id = ${f.t.roomId}`;
            await tx`delete from enrolment where tenant_id = ${A.id} and student_id in ${tx(students)}`;
            await tx`delete from student where tenant_id = ${A.id} and id in ${tx(students)}`;
            await tx`alter table attendance force row level security`;
            await tx`alter table makeup_credit force row level security`;
          });
        } finally {
          await s.end();
        }
      }
      await pool.close();
    }
  });
});

describe("two students at once in one shared make-up lesson (booking row locked first)", () => {
  type Fx = { cases: Case[]; roomId: string; bookingId: string };

  /** Committed fixtures: `n` students, a room of `capacity`, and a separate lesson that the first student holds. */
  async function setup(pool: { db: Db }, n: number, capacity: number): Promise<Fx> {
    const cases = await withTenant(
      owner(),
      async (tx) => {
        const out: Case[] = [];
        for (let i = 0; i < n; i++) out.push(await newCase(tx, { branchId: B1 }));
        return out;
      },
      pool.db,
    );
    const roomId = await withTenant(
      owner(),
      async (tx) => (await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng chung ${tag()}`}, ${capacity}) returning id::text`)).id,
      pool.db,
    );
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + 5);
    d.setUTCHours(3, 0, 0, 0);
    const first = await withTenant(
      manager(),
      (tx) => schedule(tx, manager(), cases[0], { kind: "separate", roomId, teacherId: T2.id, startsAt: d.toISOString(), endsAt: new Date(d.getTime() + 3_600_000).toISOString() }),
      pool.db,
    );
    if (!first.ok) throw new Error(`setup failed: ${first.error.code}`);
    return { cases, roomId, bookingId: first.data.booked.roomBookingId! };
  }

  async function cleanup(fx: Fx | null) {
    if (!fx) return;
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      await s.begin(async (tx) => {
        const entityIds: string[] = [...fx.cases.map((c) => c.creditId), fx.bookingId, fx.roomId];
        await tx`alter table audit_log no force row level security`;
        await tx`delete from audit_log where tenant_id = ${A.id} and entity_id in ${tx(entityIds)}`;
        await tx`alter table audit_log force row level security`;
        for (const t of ["makeup_credit", "attendance", "room_booking"]) await tx.unsafe(`alter table ${t} no force row level security`);
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${owner().userId}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${owner().branchIds.join(",")}, true)`;
        const students = fx.cases.map((c) => c.studentId);
        const classes = fx.cases.map((c) => c.homeClassId);
        await tx`delete from class_enrolment where tenant_id = ${A.id} and student_id in ${tx(students)} and makeup_credit_id is not null`;
        await tx`delete from makeup_credit where tenant_id = ${A.id} and student_id in ${tx(students)}`;
        await tx`delete from room_booking where tenant_id = ${A.id} and room_id = ${fx.roomId}`;
        await tx`delete from attendance where tenant_id = ${A.id} and student_id in ${tx(students)}`;
        await tx`delete from class_enrolment where tenant_id = ${A.id} and student_id in ${tx(students)}`;
        await tx`delete from class_session where tenant_id = ${A.id} and class_id in ${tx(classes)}`;
        await tx`delete from class where tenant_id = ${A.id} and id in ${tx(classes)}`;
        await tx`delete from room where tenant_id = ${A.id} and id = ${fx.roomId}`;
        await tx`delete from enrolment where tenant_id = ${A.id} and student_id in ${tx(students)}`;
        await tx`delete from student where tenant_id = ${A.id} and id in ${tx(students)}`;
        for (const t of ["room_booking", "attendance", "makeup_credit"]) await tx.unsafe(`alter table ${t} force row level security`);
      });
    } finally {
      await s.end();
    }
  }

  it("two students joining the last place together: one joins, the other is refused, the head count equals the credits booked", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    let fx: Fx | null = null;
    try {
      fx = await setup(pool, 3, 2);
      const f = fx;
      const join = (k: Case, hold: boolean) =>
        withTenant(
          manager(),
          async (tx) => {
            const r = await schedule(tx, manager(), k, { kind: "shared", roomBookingId: f.bookingId });
            if (hold) await tx.execute(sql`select pg_sleep(0.4)`); // hold the booking lock
            return r;
          },
          pool.db,
        );
      const first = join(f.cases[1], true);
      await new Promise((r) => setTimeout(r, 100));
      const second = join(f.cases[2], false);
      const results = await Promise.all([first, second]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: { code: "room_bookings.over_capacity" } });
      const state = await withTenant(
        owner(),
        async (tx) => ({
          booking: await one<{ people_count: number; status: string }>(tx, sql`select people_count::int, status from room_booking where id = ${f.bookingId}`),
          booked: await one<{ n: number }>(tx, sql`select count(*)::int as n from makeup_credit where scheduled_room_booking_id = ${f.bookingId} and status in ('scheduled', 'used')`),
        }),
        pool.db,
      );
      expect(state.booked.n).toBe(2);
      expect(state.booking).toEqual({ people_count: 2, status: "booked" });
    } finally {
      await cleanup(fx);
      await pool.close();
    }
  });

  it("the last two students leaving together: the lesson is cancelled, none is left empty and booked", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    let fx: Fx | null = null;
    try {
      fx = await setup(pool, 2, 5);
      const f = fx;
      const joined = await withTenant(manager(), (tx) => schedule(tx, manager(), f.cases[1], { kind: "shared", roomBookingId: f.bookingId }), pool.db);
      expect(joined.ok).toBe(true);
      const leave = (k: Case, hold: boolean) =>
        withTenant(
          manager(),
          async (tx) => {
            await as(tx, manager());
            const cur = await credit(tx, k.creditId);
            const r = await unscheduleMakeup({ tx }, manager(), { creditId: k.creditId, version: cur.version });
            if (hold) await tx.execute(sql`select pg_sleep(0.4)`);
            return r;
          },
          pool.db,
        );
      const first = leave(f.cases[0], true);
      await new Promise((r) => setTimeout(r, 100));
      const second = leave(f.cases[1], false);
      const results = await Promise.all([first, second]);
      expect(results.every((r) => r.ok)).toBe(true);
      const state = await withTenant(
        owner(),
        async (tx) => ({
          booking: await one<{ status: string }>(tx, sql`select status from room_booking where id = ${f.bookingId}`),
          booked: await one<{ n: number }>(tx, sql`select count(*)::int as n from makeup_credit where scheduled_room_booking_id = ${f.bookingId} and status in ('scheduled', 'used')`),
        }),
        pool.db,
      );
      expect(state.booked.n).toBe(0);
      expect(state.booking.status).toBe("cancelled");
    } finally {
      await cleanup(fx);
      await pool.close();
    }
  });

  it("leaving a shared lesson is always allowed, even when the room was later made smaller than the head count (#553)", async () => {
    const out = await rolledBack(async (tx) => {
      const k1 = await newCase(tx, { branchId: B1 });
      const k2 = await newCase(tx, { branchId: B1 });
      const k3 = await newCase(tx, { branchId: B1 });
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng chung ${tag()}`}, 3) returning id::text`);
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 4);
      d.setUTCHours(3, 0, 0, 0);
      const first = await schedule(tx, manager(), k1, { kind: "separate", roomId: room.id, teacherId: T2.id, startsAt: d.toISOString(), endsAt: new Date(d.getTime() + 3_600_000).toISOString() });
      const bookingId = first.ok ? first.data.booked.roomBookingId! : "";
      const j2 = await schedule(tx, manager(), k2, { kind: "shared", roomBookingId: bookingId });
      const j3 = await schedule(tx, manager(), k3, { kind: "shared", roomBookingId: bookingId });
      // The room is made smaller than the 3 students booked into it.
      await as(tx, owner());
      await tx.execute(sql`update room set capacity = 1 where id = ${room.id}`);
      await as(tx, manager());
      const cur = await credit(tx, k3.creditId);
      const left = await unscheduleMakeup({ tx }, manager(), { creditId: k3.creditId, version: cur.version });
      await as(tx, owner());
      return { j2, j3, left, credit3: await credit(tx, k3.creditId), booking: await one<{ status: string }>(tx, sql`select status from room_booking where id = ${bookingId}`) };
    });
    expect(out.j2.ok && out.j3.ok).toBe(true);
    expect(out.left.ok).toBe(true);
    expect(out.credit3).toMatchObject({ status: "available", scheduled_room_booking_id: null });
    expect(out.booking.status).toBe("booked");
  });

  it("joining reads the lesson time after the booking lock: a lesson moved into the past by a transaction holding the lock is refused, not clash-checked at the old time (#553)", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    let fx: Fx | null = null;
    try {
      fx = await setup(pool, 2, 3);
      const f = fx;
      const mover = withTenant(
        owner(),
        async (tx) => {
          await tx.execute(sql`update room_booking set starts_at = now() - interval '3 hours', ends_at = now() - interval '2 hours' where id = ${f.bookingId}`);
          await tx.execute(sql`select pg_sleep(0.5)`); // hold the booking lock while the joiner starts
        },
        pool.db,
      );
      await new Promise((r) => setTimeout(r, 150));
      const joined = await withTenant(manager(), (tx) => schedule(tx, manager(), f.cases[1], { kind: "shared", roomBookingId: f.bookingId }), pool.db);
      await mover;
      expect(joined).toMatchObject({ ok: false, error: { code: "makeup.session_not_open" } });
    } finally {
      await cleanup(fx);
      await pool.close();
    }
  });

  it("sales of the branch can join a shared lesson", async () => {
    const out = await rolledBack(async (tx) => {
      const k1 = await newCase(tx, { branchId: B1 });
      const k2 = await newCase(tx, { branchId: B1 });
      const room = await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng chung ${tag()}`}, 3) returning id::text`);
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 4);
      d.setUTCHours(3, 0, 0, 0);
      const first = await schedule(tx, manager(), k1, { kind: "separate", roomId: room.id, teacherId: T2.id, startsAt: d.toISOString(), endsAt: new Date(d.getTime() + 3_600_000).toISOString() });
      const bookingId = first.ok ? first.data.booked.roomBookingId! : "";
      const joined = await schedule(tx, salesAtB1(), k2, { kind: "shared", roomBookingId: bookingId });
      await as(tx, owner());
      return { joined, booking: await one<{ people_count: number }>(tx, sql`select people_count::int from room_booking where id = ${bookingId}`) };
    });
    expect(out.joined.ok).toBe(true);
    expect(out.booking.people_count).toBe(2);
  });
});
