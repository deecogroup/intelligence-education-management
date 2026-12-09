// Teacher timetable service (issue #40) as the APP role under row-level security, on the seed
// center A: the teacher login (teacher 1, branches 1 and 2) sees its own sessions of both
// branches and the session it substitutes, never another teacher's (AC1, AC4, AC7); the week
// view's closures and cancelled sessions (AC5); the session page with names only and a 404 for
// another teacher's session (AC3, AC7); the branch manager's view with details at their branch
// and busy elsewhere, the owner's full view (AC7); sales, accountant and HR refused; a teacher
// login without an active profile (AC8). Fixtures are written in rolled-back transactions.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import {
  getOwnTeacher,
  getSessionPage,
  getTimetableTeacher,
  getTimetableWeek,
  getTeacherTimetable,
  type TimetableDay,
} from "@/features/teachers/timetable";
import { dayBounds, timetableWeek } from "@/features/teachers/week";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers;
const TN1A = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, teacher 1
const GTB1 = sc.classes.find((c) => c.code === "GT-B1")!; // branch 1, teacher 2; teacher 1 substitutes session 3
const LTT = sc.classes.find((c) => c.code === "LT-T")!; // branch 2, teacher 3
const TN1B = sc.classes.find((c) => c.code === "TN1-B")!; // branch 2, teacher 1
const VN = "Asia/Ho_Chi_Minh";
// Week of Monday 9 November 2026: TN1-A Mon 9 and Wed 11 (branch 1), GT-B1 session 3 on Tue 10
// as substitute (branch 1), TN1-B Fri 13 (branch 2). Teacher 2 has GT-B1 Thu 12; teacher 3
// LT-T Sat 14.
const WEEK = timetableWeek("2026-11-09", VN, new Date("2026-11-10T03:00:00Z"));
const sessionOf = (classId: string, n: number) => sc.sessions.find((s) => s.classId === classId && s.sequenceNo === n)!;
const SUBSTITUTED = sessionOf(GTB1.id, 3);

function ctx(role: StaffRole, t = A, over: Partial<StaffContext> = {}): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return {
    actorType: "user",
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...over,
  };
}
const owner = () => ctx("owner");
const teacherCtx = () => ctx("teacher"); // teacher 1, branches 1 and 2
const manager = () => ctx("branch_manager"); // branch 1

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(first: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    first,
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
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
const entries = (days: TimetableDay[]) => days.flatMap((d) => d.entries);
const classIds = (days: TimetableDay[]) => new Set(entries(days).flatMap((e) => (e.classId ? [e.classId] : [])));

describe("the teacher's own timetable (AC1, AC2, AC4)", () => {
  it("sessions of both branches, labelled with their branch, the substituted session, in time order; nobody else's", async () => {
    const days = await rolledBack(teacherCtx(), async (tx) => {
      const own = await getOwnTeacher(tx, teacherCtx());
      expect(own).toEqual({ status: "ok", teacher: { id: T1.id, fullName: T1.fullName } });
      return getTimetableWeek(tx, teacherCtx(), T1.id, WEEK, VN);
    });
    expect(days.map((d) => d.date)).toEqual(WEEK.days);
    expect(days.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const all = entries(days);
    expect(all.map((e) => [e.date, e.startTime, e.endTime, e.classId, e.kind, e.branchName])).toEqual([
      ["2026-11-09", "18:00", "19:30", TN1A.id, "teacher", A.branches[0].name],
      ["2026-11-10", "18:00", "19:30", GTB1.id, "substitute", A.branches[0].name],
      ["2026-11-11", "18:00", "19:30", TN1A.id, "teacher", A.branches[0].name],
      ["2026-11-13", "17:30", "19:00", TN1B.id, "teacher", A.branches[1].name],
    ]);
    // Class, course and room are labelled; no busy slots (the teacher holds both branches).
    for (const e of all) {
      expect(e.classCode).toBeTruthy();
      expect(e.courseName).toBeTruthy();
      expect(e.roomName).toBeTruthy();
      expect(e.sessionId).toBeTruthy();
    }
    expect(classIds(days).has(LTT.id)).toBe(false);
    // Teacher 2's other GT-B1 session (Thu 12) is not there, not even as busy.
    expect(days.find((d) => d.date === "2026-11-12")!.entries).toEqual([]);
  });

  it("today's list is one day of the same data (AC1)", async () => {
    const list = await rolledBack(teacherCtx(), (tx) => getTeacherTimetable(tx, teacherCtx(), T1.id, dayBounds("2026-11-10", VN), VN));
    expect(list.map((e) => [e.sessionId, e.kind])).toEqual([[SUBSTITUTED.id, "substitute"]]);
  });

  it("a teacher cannot open another teacher's timetable: not found", async () => {
    const out = await rolledBack(teacherCtx(), async (tx) => [
      await getTimetableTeacher(tx, teacherCtx(), T2.id),
      await getTimetableTeacher(tx, teacherCtx(), T1.id),
    ]);
    expect(out).toEqual([null, { id: T1.id, fullName: T1.fullName }]);
  });

  it("asking the database for another teacher's timetable gives busy slots only, never details", async () => {
    const list = await rolledBack(teacherCtx(), (tx) => getTeacherTimetable(tx, teacherCtx(), T3.id, WEEK, VN));
    expect(list.length).toBeGreaterThan(0);
    for (const e of list) {
      expect(e.kind).toBe("busy");
      expect([e.sessionId, e.classId, e.classCode, e.className, e.courseName, e.roomName, e.status]).toEqual([null, null, null, null, null, null, null]);
    }
  });
});

describe("closures and cancelled sessions (AC5)", () => {
  it("a closed day shows its name: center-wide and the teacher's branches; a branch manager only theirs", async () => {
    const week = timetableWeek("2026-11-16", VN, new Date("2026-11-10T03:00:00Z"));
    const [teacherDays, managerDays] = await rolledBack(owner(), async (tx) => {
      await as(tx, teacherCtx());
      const a = await getTimetableWeek(tx, teacherCtx(), T1.id, week, VN);
      await as(tx, manager());
      const b = await getTimetableWeek(tx, manager(), T1.id, week, VN);
      return [a, b];
    });
    const closuresOf = (days: TimetableDay[]) => days.flatMap((d) => d.closures.map((c) => [d.date, c.name, c.branchName]));
    const [center, branch2] = sc.holidays;
    expect(closuresOf(teacherDays)).toEqual([
      ["2026-11-18", center.name, null],
      ["2026-11-21", branch2.name, A.branches[1].name],
    ]);
    // Wednesday 18 is closed: no TN1-A session that day.
    expect(teacherDays.find((d) => d.date === "2026-11-18")!.entries).toEqual([]);
    expect(closuresOf(managerDays)).toEqual([["2026-11-18", center.name, null]]);
  });

  it("a cancelled session stays in the list, marked cancelled", async () => {
    const target = sessionOf(TN1A.id, 4); // Wednesday 11 November
    const days = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`update class_session set status = 'cancelled', taught_at = null where id = ${target.id}`);
      await as(tx, teacherCtx());
      return getTimetableWeek(tx, teacherCtx(), T1.id, WEEK, VN);
    });
    const e = entries(days).find((x) => x.sessionId === target.id)!;
    expect([e.date, e.status]).toEqual(["2026-11-11", "cancelled"]);
  });
});

describe("session page (AC3, AC7)", () => {
  it("the teacher's own session and the substituted one, with names only; another teacher's session is not found", async () => {
    const own = sessionOf(TN1A.id, 1);
    const other = sessionOf(GTB1.id, 1); // teacher 2
    const otherBranch = sessionOf(LTT.id, 1); // teacher 3, branch 2
    const [mine, sub, theirs, theirs2, missing] = await rolledBack(teacherCtx(), async (tx) => [
      await getSessionPage(tx, teacherCtx(), own.id, VN),
      await getSessionPage(tx, teacherCtx(), SUBSTITUTED.id, VN),
      await getSessionPage(tx, teacherCtx(), other.id, VN),
      await getSessionPage(tx, teacherCtx(), otherBranch.id, VN),
      await getSessionPage(tx, teacherCtx(), "00000000-0000-4000-8000-000000000000", VN),
    ]);
    expect(theirs).toBeNull();
    expect(theirs2).toBeNull();
    expect(missing).toBeNull();
    expect(mine).toMatchObject({ id: own.id, kind: "teacher", classCode: "TN1-A", date: "2026-11-02", startTime: "18:00", endTime: "19:30" });
    expect(sub).toMatchObject({ id: SUBSTITUTED.id, kind: "substitute", classCode: "GT-B1" });
    // Names only: student id (React key) and full name, nothing else (defaults row 23).
    const day = "2026-11-02";
    const expected = sc.classEnrolments
      .filter((ce) => ce.classId === TN1A.id && ce.joinedOn <= day && (ce.leftOn === null || ce.leftOn >= day))
      .map((ce) => ce.studentId);
    expect(mine!.roster.map((r) => r.studentId).sort()).toEqual([...expected].sort());
    expect(mine!.roster.length).toBeGreaterThan(0);
    for (const r of [...mine!.roster, ...sub!.roster]) expect(Object.keys(r).sort()).toEqual(["fullName", "studentId", "tag"]);
  });

  it("another center's session is not found", async () => {
    const foreign = B.records.schedule.sessions[0];
    const out = await rolledBack(teacherCtx(), (tx) => getSessionPage(tx, teacherCtx(), foreign.id, VN));
    expect(out).toBeNull();
  });

  it("is for teachers: the owner and branch managers get null (they open the class)", async () => {
    const out = await rolledBack(owner(), (tx) => getSessionPage(tx, owner(), sessionOf(TN1A.id, 1).id, VN));
    expect(out).toBeNull();
  });
});

describe("branch manager and owner view (AC7)", () => {
  it("a branch-1 manager sees teacher 1's branch-1 sessions in full and the branch-2 session only as busy", async () => {
    const [teacher, days] = await rolledBack(manager(), async (tx) => [
      await getTimetableTeacher(tx, manager(), T1.id),
      await getTimetableWeek(tx, manager(), T1.id, WEEK, VN),
    ]);
    expect(teacher).toEqual({ id: T1.id, fullName: T1.fullName });
    const all = entries(days as TimetableDay[]);
    expect(all.map((e) => [e.date, e.kind, e.classId, e.branchId])).toEqual([
      ["2026-11-09", "teacher", TN1A.id, B1],
      ["2026-11-10", "substitute", GTB1.id, B1],
      ["2026-11-11", "teacher", TN1A.id, B1],
      ["2026-11-13", "busy", null, null],
    ]);
    const busy = all.find((e) => e.kind === "busy")!;
    // Branch 2 is neither named nor identified to a branch-1 manager, not even in the list key.
    expect(busy.branchName).toBeNull();
    expect(busy.branchId).toBeNull();
    expect(busy.key).not.toContain(B2);
    expect(JSON.stringify(days)).not.toContain(B2);
    expect([busy.startTime, busy.endTime, busy.sessionId, busy.classCode, busy.courseName, busy.roomName, busy.status]).toEqual([
      "17:30",
      "19:00",
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("a branch manager cannot open a teacher of another branch only; the owner opens anyone with full details", async () => {
    const [t3ForManager, t3ForOwner, days] = await rolledBack(owner(), async (tx) => {
      await as(tx, manager());
      const a = await getTimetableTeacher(tx, manager(), T3.id);
      await as(tx, owner());
      const b = await getTimetableTeacher(tx, owner(), T3.id);
      const c = await getTimetableWeek(tx, owner(), T1.id, WEEK, VN);
      return [a, b, c] as const;
    });
    expect(t3ForManager).toBeNull();
    expect(t3ForOwner).toEqual({ id: T3.id, fullName: T3.fullName });
    expect(entries(days).map((e) => e.kind)).toEqual(["teacher", "substitute", "teacher", "teacher"]);
  });

  it("another center's teacher is not found", async () => {
    const out = await rolledBack(owner(), (tx) => getTimetableTeacher(tx, owner(), B.records.schedule.teachers[0].id));
    expect(out).toBeNull();
  });

  it("owner and branch managers have no own timetable on the teacher screens", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const a = await getOwnTeacher(tx, owner());
      await as(tx, manager());
      return [a, await getOwnTeacher(tx, manager())];
    });
    expect(out).toEqual([{ status: "not_teacher" }, { status: "not_teacher" }]);
  });
});

describe("refusals and the missing profile", () => {
  it.each(["sales", "accountant", "hr"] as const)("%s: no teacher timetable (403)", async (role) => {
    const c = ctx(role);
    await rolledBack(c, async (tx) => {
      for (const p of [
        getOwnTeacher(tx, c),
        getTimetableTeacher(tx, c, T1.id),
        getTeacherTimetable(tx, c, T1.id, WEEK, VN),
        getSessionPage(tx, c, sessionOf(TN1A.id, 1).id, VN),
      ]) {
        const e = await refusal(p);
        expect(e.permission).toBe("teacher_timetable.read");
        expect(e.reason).toBe("role");
      }
    });
  });

  it("a teacher login whose profile is inactive (or missing) gets no_profile, and no sessions (AC8)", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`update teacher set is_active = false where id = ${T1.id}`);
      await as(tx, teacherCtx());
      return [
        await getOwnTeacher(tx, teacherCtx()),
        await getTimetableTeacher(tx, teacherCtx(), T1.id),
        await getSessionPage(tx, teacherCtx(), sessionOf(TN1A.id, 1).id, VN),
      ];
    });
    expect(out).toEqual([{ status: "no_profile" }, null, null]);
  });
});
