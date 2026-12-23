// Moving a student to another class of the same course (issue #144) as the APP role under row-level
// security: the move (old place left the day before, new place from the move date, on
// app_session_roster from then, audit), who may (owner, branch manager, sales; HR, accountant,
// teacher 403; another branch or center 404), the refusals (same class, other course or branch,
// closed target, full target and the manager's reason, room capacity, student clashes and the
// override, attendance in the old class, the lessons skipped or repeated and their confirmation,
// a second move of the same place), a fixed number of statements for the targets, and a move
// racing an add on the last place. Fixtures are written as the owner inside rolled-back
// transactions (the race commits its own fixture and removes it afterwards). Dates are relative to
// today in the tenant's zone.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import * as schema from "@/db/schema";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { listMoveTargets, moveStudentToClass, previewStudentMove } from "@/features/classes/move";
import { addDays } from "@/features/classes/plan";
import { addStudentsToClass, getClassRoster } from "@/features/classes/roster";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { endEnrolment } from "./end-enrolment";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [starters, b1Course] = A.records.courses;
const [T1] = A.records.schedule.teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
/** `n` days from today (tenant local). */
const d = (n: number) => addDays(TODAY, n);
/** First day in the new class in most tests; the old class started 10 days from today. */
const MOVE = d(20);

function ctx(role: StaffRole, t = A, over: Partial<StaffContext> = {}): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds, ...over };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1
const manager2 = () => ctx("branch_manager", A, { branchIds: [B2] });
const sales = () => ctx("sales"); // branch 2

let app: { db: Db; close: () => Promise<void> };
let counting: { db: Db; reset: () => void; count: () => number; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  let n = 0;
  const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  counting = { db: drizzle(client, { schema, logger: { logQuery: () => void n++ } }), reset: () => void (n = 0), count: () => n, close: () => client.end({ timeout: 5 }) };
});
afterAll(async () => {
  await app?.close();
  await counting?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(first: StaffContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    first,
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
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error!.code);

let seq = 0;
type World = {
  from: string;
  to: string;
  student: string;
  enrolmentId: string;
  /** The student's place in `from`. */
  place: string;
  fromSessions: string[];
  toSessions: string[];
};
type Opts = {
  branchId?: string;
  courseId?: string;
  toMax?: number;
  toRoom?: number;
  toStatus?: "planned" | "open" | "finished" | "cancelled";
  /** Status of the old class (default open); set after the places and sessions exist. */
  fromStatus?: "planned" | "open" | "finished" | "cancelled";
  /** Lesson numbers of the target's sessions from the move date (default 4 and 5: continues the old class). */
  toLessons?: (number | null)[];
  /** Lesson numbers of the old class's sessions (default 1..5; the first three are before the move date). */
  fromLessons?: (number | null)[];
};

async function lessonIds(tx: Tx): Promise<Map<number, string>> {
  const found = await rows<{ id: string; sequence_no: number }>(tx, sql`select id::text, sequence_no from syllabus_lesson where course_id = ${starters.id} order by sequence_no`);
  if (found.length < 8) throw new Error("the seed's starters syllabus has fewer than 8 lessons");
  return new Map(found.map((l) => [l.sequence_no, l.id]));
}

async function newClass(tx: Tx, o: { branchId: string; courseId: string; max: number; room: number; status?: string }): Promise<string> {
  seq += 1;
  const [r] = await rows<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${o.branchId}, ${`Phòng KT144 ${seq}`}, ${o.room}) returning id`);
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
        values (${A.id}, ${o.branchId}, ${o.courseId}, ${`KT144-${Date.now().toString(36)}-${seq}`.slice(0, 30)}, 'Lớp Kiểm Thử Chuyển Lớp (Mẫu)', ${T1.id}, ${r.id},
                ${d(10)}, ${o.max}, ${o.status ?? "open"}) returning id`,
  );
  return c.id;
}

/** A session at 18:00 local (11:00 UTC) on local day `day`; the teacher and room are the class's. */
async function addSession(tx: Tx, classId: string, no: number, day: string, lesson: string | null): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, syllabus_lesson_id)
        select ${A.id}, c.branch_id, c.id, ${no}, (${day}::date + time '11:00') at time zone 'UTC', (${day}::date + time '12:30') at time zone 'UTC', ${lesson}::uuid
          from class c where c.id = ${classId} returning id`,
  );
  return s.id;
}

async function student(tx: Tx, branchId: string, courseId: string, name = "Học Viên Chuyển Lớp") {
  seq += 1;
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`KT144-${Date.now().toString(36)}-${seq}`}, ${`${name} ${seq} (Mẫu)`}) returning id`,
  );
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${s.id}, ${courseId}, ${d(-30)}, 24) returning id`,
  );
  return { studentId: s.id, enrolmentId: e.id };
}
const placeIn = async (tx: Tx, classId: string, s: { studentId: string; enrolmentId: string }, joined = d(10)) => {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, (select branch_id from class where id = ${classId}), ${classId}, ${s.enrolmentId}, ${s.studentId}, ${joined}) returning id`,
  );
  return p.id;
};

/** As the owner: an old class with the student placed from its start and a target class of the same course and branch. */
async function world(tx: Tx, o: Opts = {}): Promise<World> {
  const branchId = o.branchId ?? B1;
  const courseId = o.courseId ?? starters.id;
  const lessons = await lessonIds(tx);
  const from = await newClass(tx, { branchId, courseId: starters.id, max: 10, room: 12 });
  const to = await newClass(tx, { branchId, courseId, max: o.toMax ?? 10, room: o.toRoom ?? 12, status: o.toStatus });
  const st = await student(tx, branchId, starters.id);
  const place = await placeIn(tx, from, st);
  const fromLessons = o.fromLessons ?? [1, 2, 3, 4, 5];
  const fromDays = [d(10), d(14), d(18), d(22), d(26)];
  const fromSessions: string[] = [];
  for (const [i, no] of fromLessons.entries()) fromSessions.push(await addSession(tx, from, i + 1, fromDays[i], no === null ? null : lessons.get(no)!));
  const toLessons = o.toLessons ?? [4, 5];
  const toDays = [d(21), d(25), d(29)];
  const toSessions: string[] = [];
  for (const [i, no] of toLessons.entries()) toSessions.push(await addSession(tx, to, i + 1, toDays[i], no === null ? null : lessons.get(no)!));
  if (o.fromStatus) await tx.execute(sql`update class set status = ${o.fromStatus} where id = ${from}`);
  return { from, to, student: st.studentId, enrolmentId: st.enrolmentId, place, fromSessions, toSessions };
}
const input = (w: World, over: Record<string, unknown> = {}) => ({ classId: w.from, classEnrolmentId: w.place, toClassId: w.to, movedOn: MOVE, ...over });
const sessionRoster = (tx: Tx, sessionId: string) => rows<{ student_id: string }>(tx, sql`select student_id::text from app_session_roster(${sessionId}::uuid)`);
type AuditRow = { action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> };
const auditsOf = (tx: Tx, action: string, classId: string) =>
  rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log
    where action = ${action} and (data->>'classId' = ${classId} or data->>'toClassId' = ${classId}) order by id`);
const placesOf = (tx: Tx, enrolmentId: string) =>
  rows<{ id: string; class_id: string; joined_on: string; left_on: string | null; moved_from_id: string | null }>(
    tx,
    sql`select id::text, class_id::text, joined_on::text, left_on::text, moved_from_id::text from class_enrolment where enrolment_id = ${enrolmentId} order by joined_on`,
  );

describe("the move (AC1)", () => {
  it("a branch manager moves a student: left the day before, joined on the date, on the sessions from then; audited", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      await as(tx, manager());
      const r = await moveStudentToClass({ tx }, manager(), input(w));
      const places = await placesOf(tx, w.enrolmentId);
      const oldBefore = await sessionRoster(tx, w.fromSessions[2]); // d(18), before the move
      const oldAfter = await sessionRoster(tx, w.fromSessions[3]); // d(22), after
      const newFirst = await sessionRoster(tx, w.toSessions[0]);
      const audit = await auditsOf(tx, "class.student_moved", w.to);
      const removed = await auditsOf(tx, "class.student_removed", w.from);
      const roster = await getClassRoster(tx, manager(), { id: w.to, branchId: B1, startDate: d(10), plannedEndDate: null });
      const rosterOld = await getClassRoster(tx, manager(), { id: w.from, branchId: B1, startDate: d(10), plannedEndDate: null });
      return { w, r, places, oldBefore, oldAfter, newFirst, audit, removed, roster, rosterOld };
    });
    expect(out.r.ok).toBe(true);
    if (!out.r.ok) return;
    expect(out.r.data).toMatchObject({ movedOn: MOVE, overMaximum: false, lessonGap: 0 });
    expect(out.places).toHaveLength(2);
    expect(out.places[0]).toMatchObject({ id: out.w.place, class_id: out.w.from, left_on: addDays(MOVE, -1), moved_from_id: null });
    expect(out.places[1]).toMatchObject({ id: out.r.data.classEnrolmentId, class_id: out.w.to, joined_on: MOVE, left_on: null, moved_from_id: out.w.place });
    expect(out.oldBefore.map((x) => x.student_id)).toContain(out.w.student);
    expect(out.oldAfter.map((x) => x.student_id)).not.toContain(out.w.student);
    expect(out.newFirst.map((x) => x.student_id)).toContain(out.w.student);
    expect(out.audit).toHaveLength(1);
    expect(out.audit[0]).toMatchObject({ entity_type: "class_enrolment", entity_id: out.r.data.classEnrolmentId, branch_id: B1 });
    expect(out.audit[0].data).toMatchObject({ fromClassId: out.w.from, toClassId: out.w.to, fromClassEnrolmentId: out.w.place, studentId: out.w.student, movedOn: MOVE, lessonGap: 0, overMaximum: false });
    expect(out.audit[0].data).not.toHaveProperty("reasonCode");
    expect(out.removed).toHaveLength(0); // no separate removed / added entries
    // The roster notes: moved from (new class) and moved to (old class).
    if (!out.roster || !out.rosterOld) throw new Error("rosters");
    expect(out.roster.current.find((m) => m.studentId === out.w.student)?.movedFrom).toMatchObject({ classId: out.w.from, date: MOVE });
    expect(out.rosterOld.past.concat(out.rosterOld.current).find((m) => m.studentId === out.w.student)?.movedTo).toMatchObject({ classId: out.w.to, date: MOVE });
  });

  it("the preview writes nothing and shows the last day, the first session and the places", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      await as(tx, manager());
      const before = await placesOf(tx, w.enrolmentId);
      const p = await previewStudentMove(tx, manager(), input(w));
      const after = await placesOf(tx, w.enrolmentId);
      return { w, p, before, after };
    });
    expect(out.after).toEqual(out.before);
    if (!out.p.ok) throw new Error(out.p.error.code);
    expect(out.p.data).toMatchObject({ movedOn: MOVE, lastDayInOld: addDays(MOVE, -1), lessonGap: { offset: 0 }, capacity: { count: 0, maxStudents: 10, overMaximum: false, blockedBy: null } });
    expect(out.p.data.firstSession?.id).toBe(out.w.toSessions[0]);
    expect(out.p.data.clashes.clashes).toEqual([]);
  });

  it("owner and sales move too (sales at their branch, not before today)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w1 = await world(tx);
      const w2 = await world(tx, { branchId: B2 });
      await as(tx, owner());
      const byOwner = await moveStudentToClass({ tx }, owner(), input(w1));
      await as(tx, sales());
      const bySales = await moveStudentToClass({ tx }, sales(), input(w2));
      // The target started 20 days ago and the student has been in the old class since: a manager may back-date, sales not.
      await as(tx, owner());
      const w3 = await world(tx, { branchId: B2 });
      await tx.execute(sql`update class set start_date = ${d(-20)} where id = ${w3.to}`);
      await tx.execute(sql`update class_enrolment set joined_on = ${d(-20)} where id = ${w3.place}`);
      await as(tx, sales());
      const past = await moveStudentToClass({ tx }, sales(), input(w3, { movedOn: d(-1) }));
      await as(tx, manager2());
      const backDated = await moveStudentToClass({ tx }, manager2(), input(w3, { movedOn: d(-1), lessonGapConfirmed: true }));
      return { byOwner: code(byOwner), bySales: code(bySales), past, backDated: code(backDated) };
    });
    expect(r.byOwner).toBe("ok");
    expect(r.bySales).toBe("ok");
    expect(r.past).toMatchObject({ ok: false, error: { code: "classes.joined_in_past" } });
    expect(r.backDated).toBe("ok");
  });
});

describe("target list counts (#380)", () => {
  it("counts places on the move date the dialog offers first, the same number the preview gives for it, not on today", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { toMax: 10, toRoom: 12 });
      // A place in the target that is still there today but leaves the day before the target starts (the class starts on d(10), so the first move date is that or later).
      const other = await student(tx, B1, starters.id, "Học Viên Rời Sớm");
      await placeIn(tx, w.to, other, d(0));
      await tx.execute(sql`update class_enrolment set left_on = ${d(8)} where class_id = ${w.to} and student_id = ${other.studentId}`);
      await as(tx, manager());
      const list = await listMoveTargets(tx, manager(), { classId: w.from, classEnrolmentId: w.place });
      const target = list.ok ? list.data.targets.find((t) => t.classId === w.to) : undefined;
      const preview = await previewStudentMove(tx, manager(), input(w, { movedOn: target?.countedOn }));
      return { target, preview };
    });
    expect(r.target?.count).toBe(0);
    expect(r.target?.countedOn).toBe(r.target?.defaultMovedOn);
    expect(r.preview.ok && r.preview.data.capacity.count).toBe(r.target?.count);
  });
});

describe("permissions (AC4)", () => {
  it("HR, accountant and teacher are refused (403) before anything is read", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      const out: Record<string, ForbiddenError> = {};
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = await refusal(moveStudentToClass({ tx }, ctx(role), input(w)));
        await refusal(previewStudentMove(tx, ctx(role), input(w)));
        await refusal(listMoveTargets(tx, ctx(role), { classId: w.from, classEnrolmentId: w.place }));
      }
      return out;
    });
    expect(Object.keys(r)).toEqual(["hr", "accountant", "teacher"]);
  });

  it("another branch's manager and another center's manager get not_found", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      await as(tx, manager2());
      const otherBranch = await moveStudentToClass({ tx }, manager2(), input(w));
      const otherBranchTargets = await listMoveTargets(tx, manager2(), { classId: w.from, classEnrolmentId: w.place });
      const otherCenter = ctx("branch_manager", B);
      await as(tx, otherCenter);
      const otherTenant = await moveStudentToClass({ tx }, otherCenter, input(w));
      return { otherBranch, otherBranchTargets, otherTenant };
    });
    expect(r.otherBranch).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.otherBranchTargets).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(r.otherTenant).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("refusals", () => {
  it("same class 422; target of another course or branch 422; closed target 409; a trial or unknown place not found", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      const otherCourse = await newClass(tx, { branchId: B1, courseId: b1Course.id, max: 10, room: 12 });
      const otherBranch = await newClass(tx, { branchId: B2, courseId: starters.id, max: 10, room: 12 });
      const closed = await world(tx, { toStatus: "finished" });
      await as(tx, owner());
      return {
        same: await moveStudentToClass({ tx }, owner(), input(w, { toClassId: w.from })),
        course: await moveStudentToClass({ tx }, owner(), input(w, { toClassId: otherCourse })),
        branch: await moveStudentToClass({ tx }, owner(), input(w, { toClassId: otherBranch })),
        closed: await moveStudentToClass({ tx }, owner(), input(closed)),
        unknown: await moveStudentToClass({ tx }, owner(), input(w, { classEnrolmentId: w.student })),
        invalid: await moveStudentToClass({ tx }, owner(), { ...input(w), extra: 1 }),
      };
    });
    expect(r.same).toMatchObject({ error: { code: "classes.move_same_class" } });
    expect(r.course).toMatchObject({ error: { code: "classes.move_other_course" } });
    expect(r.branch).toMatchObject({ error: { code: "classes.move_other_course" } });
    expect(r.closed).toMatchObject({ error: { code: "classes.class_closed" } });
    expect(r.unknown).toMatchObject({ error: { code: "not_found" } });
    expect(r.invalid).toMatchObject({ error: { code: "validation.invalid" } });
  });

  it("moving out of an old class needs it planned or open: finished and cancelled are 409 in the preview, the save and the target list (#380)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const out: Record<string, { preview: string; targets: string; save: string }> = {};
      for (const status of ["planned", "open", "finished", "cancelled"] as const) {
        const w = await world(tx, { fromStatus: status });
        await as(tx, owner());
        const targets = await listMoveTargets(tx, owner(), { classId: w.from, classEnrolmentId: w.place });
        const preview = await previewStudentMove(tx, owner(), input(w));
        const save = await moveStudentToClass({ tx }, owner(), input(w));
        out[status] = { preview: code(preview), targets: code(targets), save: code(save) };
      }
      return out;
    });
    const ok = { preview: "ok", targets: "ok", save: "ok" };
    const closed = { preview: "classes.class_closed", targets: "classes.class_closed", save: "classes.class_closed" };
    expect(r).toEqual({ planned: ok, open: ok, finished: closed, cancelled: closed });
  });

  it("the move date: after the old joined date, within the target's bounds by role, not before attendance", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      await as(tx, manager());
      const sameDay = await moveStudentToClass({ tx }, manager(), input(w, { movedOn: d(10) }));
      const beforeStart = await moveStudentToClass({ tx }, manager(), input(w, { movedOn: d(5) }));
      // Attendance in the old class on d(18): the move must be after it.
      await as(tx, owner());
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
        values (${A.id}, ${B1}, ${w.fromSessions[2]}, ${w.from}, ${w.place}, ${w.student}, 'present')`);
      await as(tx, manager());
      const onAttended = await moveStudentToClass({ tx }, manager(), input(w, { movedOn: d(18) }));
      const afterAttended = await moveStudentToClass({ tx }, manager(), input(w, { movedOn: d(19), lessonGapConfirmed: true }));
      return { sameDay, beforeStart, onAttended, afterAttended: code(afterAttended) };
    });
    expect(r.sameDay).toMatchObject({ error: { code: "classes.move_before_joined", meta: { date: d(11) } } });
    expect(r.beforeStart).toMatchObject({ error: { code: "classes.move_before_joined" } });
    expect(r.onAttended).toMatchObject({ error: { code: "classes.left_before_attendance", meta: { date: d(18) } } });
    expect(r.afterAttended).toBe("ok");
  });

  it("a second move of the same place is refused; so is a target the enrolment already has a place in", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      const third = await newClass(tx, { branchId: B1, courseId: starters.id, max: 10, room: 12 });
      await as(tx, manager());
      const first = await moveStudentToClass({ tx }, manager(), input(w));
      const second = await moveStudentToClass({ tx }, manager(), input(w, { toClassId: third }));
      // The place in the new class cannot go back to the old class (a place per class, ever).
      const newPlace = first.ok ? first.data.classEnrolmentId : "";
      const back = await moveStudentToClass({ tx }, manager(), { classId: w.to, classEnrolmentId: newPlace, toClassId: w.from, movedOn: d(25), lessonGapConfirmed: true });
      return { first: code(first), second, back };
    });
    expect(r.first).toBe("ok");
    expect(r.second).toMatchObject({ error: { code: "classes.student_already_left" } });
    expect(r.back).toMatchObject({ error: { code: "classes.student_in_class" } });
  });

  it("a cancelled enrolment cannot be moved", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      await tx.execute(endEnrolment(w.enrolmentId, "cancelled"));
      await as(tx, manager());
      return moveStudentToClass({ tx }, manager(), input(w));
    });
    expect(r).toMatchObject({ error: { code: "classes.student_not_eligible" } });
  });
});

describe("capacity (defaults row 24)", () => {
  async function fillTarget(tx: Tx, w: World, n: number) {
    for (let i = 0; i < n; i++) await placeIn(tx, w.to, await student(tx, B1, starters.id, "Học Viên Đủ Chỗ"));
  }

  it("a full class: sales refused, a manager needs a reason and passes with it; the room capacity is hard for everyone", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { toMax: 1, toRoom: 2 });
      await fillTarget(tx, w, 1);
      const preview = await (async () => {
        await as(tx, manager());
        return previewStudentMove(tx, manager(), input(w));
      })();
      await as(tx, ctx("sales", A, { branchIds: [B1] }));
      const bySales = await moveStudentToClass({ tx }, ctx("sales", A, { branchIds: [B1] }), input(w));
      await as(tx, manager());
      const noReason = await moveStudentToClass({ tx }, manager(), input(w));
      const withReason = await moveStudentToClass({ tx }, manager(), input(w, { reasonCode: "manager_decision" }));
      const audit = await auditsOf(tx, "class.student_moved", w.to);
      const w2 = await world(tx, { toMax: 5, toRoom: 1 });
      await fillTarget(tx, w2, 1);
      await as(tx, owner());
      const roomFull = await moveStudentToClass({ tx }, owner(), input(w2, { reasonCode: "manager_decision" }));
      const roomPreview = await previewStudentMove(tx, owner(), input(w2));
      return { preview, bySales, noReason, withReason, audit, roomFull, roomPreview };
    });
    expect(r.preview.ok && r.preview.data.capacity).toMatchObject({ count: 1, maxStudents: 1, overMaximum: true, blockedBy: null });
    expect(r.bySales).toMatchObject({ error: { code: "classes.class_full" } });
    expect(r.noReason).toMatchObject({ error: { code: "classes.override_reason_required" } });
    expect(r.withReason).toMatchObject({ ok: true, data: { overMaximum: true } });
    expect(r.audit[0].data).toMatchObject({ overMaximum: true, reasonCode: "manager_decision" });
    expect(r.roomFull).toMatchObject({ error: { code: "classes.room_full" } });
    expect(r.roomPreview.ok && r.roomPreview.data.capacity.blockedBy).toBe("room");
  });

  it("places that left before the move date do not count", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { toMax: 1, toRoom: 2 });
      const other = await student(tx, B1, starters.id);
      await placeIn(tx, w.to, other);
      await tx.execute(sql`update class_enrolment set left_on = ${d(15)} where class_id = ${w.to}`);
      await as(tx, manager());
      return moveStudentToClass({ tx }, manager(), input(w));
    });
    expect(code(r)).toBe("ok");
  });
});

describe("clashes (#100)", () => {
  it("the student's own overlap needs an override: manager with a reason passes (audited), without it is refused, sales never", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      // A second enrolment of the same student in another course-class that meets at the same time as the target's first session.
      const [e2] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${w.student}, ${b1Course.id}, ${d(-30)}, 12) returning id`,
      );
      const third = await newClass(tx, { branchId: B1, courseId: b1Course.id, max: 10, room: 12 });
      await addSession(tx, third, 1, d(21), null);
      await placeIn(tx, third, { studentId: w.student, enrolmentId: e2.id }, d(10));
      await as(tx, manager());
      const preview = await previewStudentMove(tx, manager(), input(w));
      const plain = await moveStudentToClass({ tx }, manager(), input(w));
      const salesCtx = ctx("sales", A, { branchIds: [B1] });
      await as(tx, salesCtx);
      const bySales = await moveStudentToClass({ tx }, salesCtx, input(w, { clashOverride: { reasonCode: "manager_decision" } }));
      await as(tx, manager());
      const overridden = await moveStudentToClass({ tx }, manager(), input(w, { clashOverride: { reasonCode: "manager_decision" } }));
      const audit = await rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = 'class.clash_overridden' and entity_id = ${w.to}`);
      return { preview, plain, bySales, overridden, audit };
    });
    expect(r.preview.ok && r.preview.data.clashes.clashes.map((c) => c.kind)).toEqual(["student"]);
    expect(r.preview.ok && r.preview.data.clashes.needsOverride).toBe(true);
    expect(r.plain).toMatchObject({ error: { code: "classes.clashes" } });
    expect(r.bySales).toMatchObject({ error: { code: "classes.clash_override_not_allowed" } });
    expect(r.overridden.ok).toBe(true);
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0].data).toMatchObject({ via: "student_moved", reasonCode: "manager_decision", kinds: ["student"], studentIds: [expect.any(String)] });
  });

  it("the old class's own sessions from the move date are not a clash, and other students of the target are not checked", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      // The target's first session meets at the time of the old class's session on d(22).
      const w = await world(tx);
      await tx.execute(sql`update class_session set starts_at = (${d(22)}::date + time '11:00') at time zone 'UTC', ends_at = (${d(22)}::date + time '12:30') at time zone 'UTC' where id = ${w.toSessions[0]}`);
      // Another student of the target who also attends an overlapping third class: not this move's business.
      const other = await student(tx, B1, starters.id);
      await placeIn(tx, w.to, other);
      const [e2] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${other.studentId}, ${b1Course.id}, ${d(-30)}, 12) returning id`,
      );
      const third = await newClass(tx, { branchId: B1, courseId: b1Course.id, max: 10, room: 12 });
      await addSession(tx, third, 1, d(22), null);
      await placeIn(tx, third, { studentId: other.studentId, enrolmentId: e2.id }, d(10));
      await as(tx, manager());
      return previewStudentMove(tx, manager(), input(w));
    });
    expect(r.ok && r.data.clashes.clashes).toEqual([]);
  });
});

describe("lessons skipped or repeated (AC2)", () => {
  it("skipped: shown with titles, refused until confirmed; the figure is audited", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { toLessons: [6, 7] }); // old class last before the date: lesson 3; the new one starts at 6: skips 4 and 5
      await as(tx, manager());
      const preview = await previewStudentMove(tx, manager(), input(w));
      const refused = await moveStudentToClass({ tx }, manager(), input(w));
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where enrolment_id = ${w.enrolmentId}`);
      const confirmed = await moveStudentToClass({ tx }, manager(), input(w, { lessonGapConfirmed: true }));
      const audit = await auditsOf(tx, "class.student_moved", w.to);
      return { preview, refused, n: n.n, confirmed, audit };
    });
    if (!r.preview.ok) throw new Error(r.preview.error.code);
    expect(r.preview.data.lessonGap.offset).toBe(2);
    expect(r.preview.data.lessonGap.skipped.map((l) => l.sequenceNo)).toEqual([4, 5]);
    expect(r.preview.data.lessonGap.skipped[0].title).toEqual(expect.any(String));
    expect(r.refused).toMatchObject({ error: { code: "classes.move_lesson_gap_unconfirmed", details: { lessonGap: { offset: 2 } } } });
    expect(r.n).toBe(1); // nothing written by the refusal
    expect(r.confirmed).toMatchObject({ ok: true, data: { lessonGap: 2 } });
    expect(r.audit[0].data).toMatchObject({ lessonGap: 2 });
  });

  it("repeated: negative offset needs the tick too; unlinked sessions compare nothing and need none", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const repeated = await world(tx, { toLessons: [2, 3] }); // last old before the date: 3; new starts at 2: repeats 2 and 3
      const unlinked = await world(tx, { toLessons: [null, null] });
      const noSession = await world(tx, { toLessons: [] });
      await as(tx, manager());
      return {
        preview: await previewStudentMove(tx, manager(), input(repeated)),
        refused: await moveStudentToClass({ tx }, manager(), input(repeated)),
        unlinked: await moveStudentToClass({ tx }, manager(), input(unlinked)),
        noSession: await previewStudentMove(tx, manager(), input(noSession)),
      };
    });
    if (!r.preview.ok) throw new Error(r.preview.error.code);
    expect(r.preview.data.lessonGap.offset).toBe(-2);
    expect(r.preview.data.lessonGap.repeated.map((l) => l.sequenceNo)).toEqual([2, 3]);
    expect(r.refused).toMatchObject({ error: { code: "classes.move_lesson_gap_unconfirmed" } });
    expect(r.unlinked).toMatchObject({ ok: true, data: { lessonGap: null } });
    expect(r.noSession.ok && r.noSession.data).toMatchObject({ firstSession: null, lessonGap: { offset: null } });
  });
});

describe("targets", () => {
  it("lists classes of the same course and branch, open or planned, without a place of this enrolment, with a fixed number of statements", async () => {
    let few = 0;
    let many = 0;
    const out = await rolledBack(
      owner(),
      async (tx) => {
        const w = await world(tx);
        const planned = await newClass(tx, { branchId: B1, courseId: starters.id, max: 4, room: 12, status: "planned" });
        await newClass(tx, { branchId: B1, courseId: starters.id, max: 4, room: 12, status: "finished" });
        await newClass(tx, { branchId: B1, courseId: b1Course.id, max: 4, room: 12 });
        await newClass(tx, { branchId: B2, courseId: starters.id, max: 4, room: 12 });
        const visited = await newClass(tx, { branchId: B1, courseId: starters.id, max: 4, room: 12 });
        await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${B1}, ${visited}, ${w.enrolmentId}, ${w.student}, ${d(1)}, ${d(2)})`);
        await as(tx, manager());
        counting.reset();
        const r = await listMoveTargets(tx, manager(), { classId: w.from, classEnrolmentId: w.place });
        few = counting.count();
        for (let i = 0; i < 6; i++) await newClass(tx, { branchId: B1, courseId: starters.id, max: 4, room: 12 });
        counting.reset();
        const r2 = await listMoveTargets(tx, manager(), { classId: w.from, classEnrolmentId: w.place });
        many = counting.count();
        return { w, planned, r, r2 };
      },
      counting.db,
    );
    if (!out.r.ok || !out.r2.ok) throw new Error("targets");
    const mine = (ts: { code: string; classId: string }[]) => ts.filter((t) => t.code.startsWith("KT144-"));
    expect(mine(out.r.data.targets).map((t) => t.classId).sort()).toEqual([out.w.to, out.planned].sort());
    const target = out.r.data.targets.find((t) => t.classId === out.w.to)!;
    expect(target).toMatchObject({ count: 0, maxStudents: 10, roomCapacity: 12, teacherName: T1.fullName, startDate: d(10), movedOnMin: d(11), defaultMovedOn: d(11) });
    expect(mine(out.r2.data.targets)).toHaveLength(8);
    expect(many).toBe(few);
    expect(few).toBeLessThanOrEqual(12);
  });
});

describe("a move racing an add on the last place", () => {
  it("one wins, the other is refused (class rows locked in order)", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    const salesB1 = ctx("sales", A, { branchIds: [B1] });
    let fixture: { w: World; other: { studentId: string; enrolmentId: string } } | null = null;
    try {
      fixture = await withTenant(
        owner(),
        async (tx) => {
          const w = await world(tx, { toMax: 1, toRoom: 12 });
          return { w, other: await student(tx, B1, starters.id) };
        },
        pool.db,
      );
      const { w, other } = fixture;
      const first = withTenant(
        salesB1,
        async (tx) => {
          const r = await moveStudentToClass({ tx }, salesB1, input(w, { movedOn: d(20) }));
          await tx.execute(sql`select pg_sleep(0.4)`); // hold the class locks
          return r;
        },
        pool.db,
      );
      await new Promise((r) => setTimeout(r, 100));
      const second = withTenant(salesB1, (tx) => addStudentsToClass({ tx }, salesB1, { classId: w.to, enrolmentIds: [other.enrolmentId], joinedOn: d(20) }), pool.db);
      const results = await Promise.all([first, second]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      const refused = results.filter((r) => !r.ok);
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({ ok: false, error: { code: "classes.class_full" } });
      const [n] = await withTenant(owner(), (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where class_id = ${w.to}`), pool.db);
      expect(n.n).toBe(1);
    } finally {
      if (fixture) {
        const f = fixture;
        const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
        try {
          await s.begin(async (tx) => {
            // The owner role: the fixture's rows, then the audit entries (committed class.* entries would block the rollback tests).
            await tx`alter table audit_log no force row level security`;
            await tx`delete from audit_log where tenant_id = ${A.id} and (data->>'classId' in (${f.w.from}, ${f.w.to}) or data->>'toClassId' = ${f.w.to})`;
            await tx`alter table audit_log force row level security`;
            // Row security is forced for the owner role too: delete inside the tenant context.
            await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                            set_config('app.user_id', ${owner().userId}, true), set_config('app.role', 'owner', true),
                            set_config('app.branch_ids', ${owner().branchIds.join(",")}, true)`;
            await tx`delete from class_enrolment where tenant_id = ${A.id} and class_id in (${f.w.from}, ${f.w.to}) and moved_from_id is not null`;
            await tx`delete from class_enrolment where tenant_id = ${A.id} and class_id in (${f.w.from}, ${f.w.to})`;
            await tx`delete from class_session where tenant_id = ${A.id} and class_id in (${f.w.from}, ${f.w.to})`;
            const roomIds = (await tx<{ room_id: string | null }[]>`select room_id::text from class where tenant_id = ${A.id} and id in (${f.w.from}, ${f.w.to})`).flatMap((r) => (r.room_id ? [r.room_id] : []));
            await tx`delete from class where tenant_id = ${A.id} and id in (${f.w.from}, ${f.w.to})`;
            if (roomIds.length) await tx`delete from room where tenant_id = ${A.id} and id in ${tx(roomIds)}`;
            await tx`delete from enrolment where tenant_id = ${A.id} and id in (${f.w.enrolmentId}, ${f.other.enrolmentId})`;
            await tx`delete from student where tenant_id = ${A.id} and id in (${f.w.student}, ${f.other.studentId})`;
          });
        } finally {
          await s.end();
        }
      }
      await pool.close();
    }
  });
});

// ---- The family message (issue #378) ----------------------------------------------------------
function recordingJobs(): JobSender & { sent: unknown[] } {
  const sent: unknown[] = [];
  return { sent, async sendDeliver(_tx, payload) { sent.push(payload); } };
}
const setSetting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const grantMessages = (tx: Tx, studentId: string, decision = "granted") =>
  tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, note)
    values (${A.id}, ${studentId}, 'messages', ${decision}, 'staff', 'test-378', ${owner().userId},
            ${decision === "withdrawn" ? "Ghi chú mẫu (FAKE)" : null})`);
const classChangeMessages = (tx: Tx, studentId: string) =>
  rows<{ related_id: string; recipient_kind: string; branch_id: string }>(
    tx,
    sql`select related_id::text, recipient_kind, branch_id::text from message where student_id = ${studentId} and message_type = 'class_change'`,
  );

describe("the family message (#378)", () => {
  type Setup = { consent?: boolean; setting?: boolean; typeOff?: boolean; typeBackOn?: boolean; toLessons?: (number | null)[] };
  async function moveWith(c: StaffContext, o: Setup, extra: Record<string, unknown> = {}, worldOpts: Opts = {}) {
    return rolledBack(owner(), async (tx) => {
      const w = await world(tx, worldOpts);
      if (o.consent !== false) await grantMessages(tx, w.student);
      if (o.setting === false) await setSetting(tx, "messaging.class_change_enabled", false);
      if (o.typeOff) await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by) values (${A.id}, 'class_change', false, ${owner().userId}) on conflict (tenant_id, message_type) do update set enabled = false`);
      if (o.typeBackOn) await tx.execute(sql`delete from message_setting where tenant_id = ${A.id} and message_type = 'class_change'`);
      await as(tx, c);
      const jobs = recordingJobs();
      const preview = await previewStudentMove(tx, c, input(w, extra));
      const r = await moveStudentToClass({ tx, jobs }, c, input(w, extra));
      await as(tx, owner()); // the message log is not for every role to read
      const msgs = await classChangeMessages(tx, w.student);
      const audit = await auditsOf(tx, "class.student_moved", w.to);
      return { w, r, preview, msgs, jobs, audit };
    });
  }

  it("queued: one message for the new place, recipient the student, branch of the target; audit names the outcome", async () => {
    const out = await moveWith(manager(), {});
    if (!out.r.ok) throw new Error(out.r.error.code);
    expect(out.r.data.message).toBe("queued");
    expect(out.msgs).toEqual([{ related_id: out.r.data.classEnrolmentId, recipient_kind: "student", branch_id: B1 }]);
    expect(out.jobs.sent).toHaveLength(1);
    expect(out.audit[0].data).toMatchObject({ familyNotice: "queued" });
    if (!out.preview.ok) throw new Error("preview");
    expect(out.preview.data.familyMessage).toEqual({ enabled: true, consent: true });
  });

  it("sales files it too (allowed by the database)", async () => {
    const out = await moveWith(sales(), {}, {}, { branchId: B2 });
    if (!out.r.ok) throw new Error(out.r.error.code);
    expect(out.r.data.message).toBe("queued");
    expect(out.msgs).toHaveLength(1);
  });

  it("not_sent when the box is unticked; nothing filed", async () => {
    const out = await moveWith(manager(), {}, { notifyFamily: false });
    if (!out.r.ok) throw new Error(out.r.error.code);
    expect(out.r.data.message).toBe("not_sent");
    expect(out.msgs).toHaveLength(0);
    expect(out.jobs.sent).toHaveLength(0);
  });

  it("disabled when the center setting is off (wins over the box); the preview says so", async () => {
    const out = await moveWith(manager(), { setting: false });
    if (!out.r.ok) throw new Error(out.r.error.code);
    expect(out.r.data.message).toBe("disabled");
    expect(out.msgs).toHaveLength(0);
    if (!out.preview.ok) throw new Error("preview");
    expect(out.preview.data.familyMessage.enabled).toBe(false);
  });

  it("disabled when the class_change message type is switched off (#447); queued again once the row is gone", async () => {
    const off = await moveWith(manager(), { typeOff: true });
    if (!off.r.ok) throw new Error(off.r.error.code);
    expect(off.r.data.message).toBe("disabled");
    expect(off.msgs).toHaveLength(0);
    expect(off.jobs.sent).toHaveLength(0);
    if (!off.preview.ok) throw new Error("preview");
    expect(off.preview.data.familyMessage.enabled).toBe(false);
    // Off wins over an unticked box too.
    const unticked = await moveWith(manager(), { typeOff: true }, { notifyFamily: false });
    if (!unticked.r.ok) throw new Error(unticked.r.error.code);
    expect(unticked.r.data.message).toBe("disabled");
    const back = await moveWith(manager(), { typeOff: true, typeBackOn: true });
    if (!back.r.ok) throw new Error(back.r.error.code);
    expect(back.r.data.message).toBe("queued");
    expect(back.msgs).toHaveLength(1);
  });

  it("no_consent without a granted messages consent; the preview says so", async () => {
    const out = await moveWith(manager(), { consent: false });
    if (!out.r.ok) throw new Error(out.r.error.code);
    expect(out.r.data.message).toBe("no_consent");
    expect(out.msgs).toHaveLength(0);
    if (!out.preview.ok) throw new Error("preview");
    expect(out.preview.data.familyMessage).toEqual({ enabled: true, consent: false });
  });

  it("no_session when the new class has no session to come", async () => {
    const out = await moveWith(manager(), {}, {}, { toLessons: [] });
    if (!out.r.ok) throw new Error(out.r.error.code);
    expect(out.r.data.message).toBe("no_session");
    expect(out.msgs).toHaveLength(0);
  });

  it("a refused move files nothing; a second try after the first move is refused and still one message", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { toLessons: [6, 7] }); // lessons skipped: needs the tick
      await grantMessages(tx, w.student);
      await as(tx, manager());
      const refused = await moveStudentToClass({ tx, jobs: recordingJobs() }, manager(), input(w));
      const afterRefused = await classChangeMessages(tx, w.student);
      const ok1 = await moveStudentToClass({ tx, jobs: recordingJobs() }, manager(), input(w, { lessonGapConfirmed: true }));
      const again = await moveStudentToClass({ tx, jobs: recordingJobs() }, manager(), input(w, { lessonGapConfirmed: true }));
      const afterAll = await classChangeMessages(tx, w.student);
      return { refused: code(refused), afterRefused, ok1: code(ok1), again: code(again), afterAll };
    });
    expect(out.refused).toBe("classes.move_lesson_gap_unconfirmed");
    expect(out.afterRefused).toHaveLength(0);
    expect(out.ok1).toBe("ok");
    expect(out.again).not.toBe("ok");
    expect(out.afterAll).toHaveLength(1);
  });
});
