// Attendance (issue #41) as the APP role under row-level security, on the seed center A: the
// teacher's sheet and save inside the window (AC1-AC4), corrections audited with the previous
// value (AC5), the window closed before it opens (AC6) and after the teacher's edit window
// (owner and branch managers correct with a reason), 404 for another teacher's, branch's or
// center's session and 403 on writes for sales, accountant and HR, who still read (AC7), one
// savepoint for a save (AC8), the substitute takes attendance and the replaced class teacher
// does not (defaults row 40), cancelled sessions. Fixtures are written in rolled-back
// transactions with times relative to the database's now(), so the seed stays intact.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { classSession, type AttendanceStatus, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getAttendanceSheet, getAttendanceWindow, saveAttendance, type AttendanceSheet } from "@/features/attendance/service";
import { mergeReloaded, storedFromRows, type SheetMark } from "@/features/attendance/sheet";
import type { StaffContext } from "@/lib/auth/session";
import type { Result } from "@/lib/errors";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers; // T1: the teacher login (branches 1, 2); T2 branch 1; T3 branch 2
const [starters] = A.records.courses;

function ctx(role: StaffRole, t = A, over: Partial<StaffContext> = {}): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds, ...over };
}
const owner = () => ctx("owner");
const teacher = () => ctx("teacher"); // teacher 1, branches 1 and 2
const manager = () => ctx("branch_manager"); // branch 1

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
const errorCode = (r: Result<unknown>) => (r.ok ? "ok" : r.error.code);

type Fixture = { classId: string; sessionId: string; students: string[] };
let seq = 0;

/**
 * As the owner (call first in the transaction): a class at `branchId` taught by `teacherId`,
 * `count` students on its roster since ten days ago, and one session starting `startsIn`
 * minutes from the database's now() (negative: in the past), 90 minutes long.
 */
async function fixture(
  tx: Tx,
  o: { teacherId: string; substituteId?: string | null; branchId?: string; startsIn: number; count?: number; status?: "scheduled" | "cancelled" },
): Promise<Fixture> {
  await as(tx, owner());
  const branchId = o.branchId ?? B1;
  const code = `ATT-${++seq}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${branchId}, ${starters.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${o.teacherId}, (now() - interval '10 days')::date, 12, 'open') returning id`,
  );
  const students: string[] = [];
  for (let i = 0; i < (o.count ?? 3); i++) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`${code}-${i}`}, ${`Học Viên Điểm Danh ${i} (Mẫu)`}) returning id`,
    );
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${branchId}, ${s.id}, ${starters.id}, (now() - interval '10 days')::date) returning id`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
      values (${A.id}, ${branchId}, ${c.id}, ${e.id}, ${s.id}, (now() - interval '10 days')::date)`);
    students.push(s.id);
  }
  const [session] = await rows<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, substitute_teacher_id, status)
        values (${A.id}, ${branchId}, ${c.id}, 1, now() + make_interval(mins => ${o.startsIn}), now() + make_interval(mins => ${o.startsIn + 90}),
                ${o.teacherId}, ${o.substituteId ?? null}, ${o.status ?? "scheduled"}) returning id`,
  );
  return { classId: c.id, sessionId: session.id, students };
}

/** Attendance stored by the owner for a fixture session (e.g. a past one), all present. */
async function recordAsOwner(tx: Tx, f: Fixture) {
  await as(tx, owner());
  const r = await saveAttendance({ tx }, owner(), { sessionId: f.sessionId, marks: f.students.map((studentId) => ({ studentId, status: "present", note: null, version: null })) });
  expect(errorCode(r)).toBe("ok");
}

type Mark = { studentId: string; status: AttendanceStatus; note: string | null; version: number | null };
const allPresent = (f: Fixture): Mark[] => f.students.map((studentId) => ({ studentId, status: "present", note: null, version: null }));
const auditOf = (tx: Tx, action: string, entityIds: string[]) =>
  rows<{ action: string; entity_type: string; entity_id: string; actor_user_id: string; branch_id: string; data: Record<string, unknown> }>(
    tx,
    sql`select action, entity_type, entity_id, actor_user_id, branch_id, data from audit_log
         where tenant_id = ${A.id} and action = ${action} and entity_id in ${entityIds.length ? sql`(${sql.join(entityIds.map((id) => sql`${id}`), sql`, `)})` : sql`(null)`}
         order by occurred_at, id`,
  );
const sessionRow = async (tx: Tx, id: string) =>
  (await rows<{ status: string; taught_at: string | null; starts_at: string }>(tx, sql`select status, taught_at, starts_at from class_session where id = ${id}`))[0];

describe("the teacher takes attendance inside the window (AC1-AC4)", () => {
  it("lists every roster student unmarked, refuses an incomplete save, then saves all, marks taught and audits once", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -60 });
      await as(tx, teacher());
      const sheet = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const incomplete = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: allPresent(f).slice(1) });
      const nothing = await rows<{ n: number }>(tx, sql`select count(*)::int as n from attendance where class_session_id = ${f.sessionId}`);
      const marks = allPresent(f);
      marks[1] = { ...marks[1], status: "absent" };
      marks[2] = { ...marks[2], status: "late", note: "  Đến sau 15 phút " };
      const saved = await saveAttendance({ tx, request: { userAgent: "vitest" } }, teacher(), { sessionId: f.sessionId, marks });
      await as(tx, owner());
      const stored = await rows<{ student_id: string; status: string; note: string | null; recorded_by: string; updated_by: string; version: number }>(
        tx,
        sql`select student_id, status, note, recorded_by, updated_by, version from attendance where class_session_id = ${f.sessionId} order by student_id`,
      );
      const session = await sessionRow(tx, f.sessionId);
      const audits = await auditOf(tx, "attendance.recorded", [f.sessionId]);
      // A repeated save (the answer was lost, AC8) writes nothing more.
      await as(tx, teacher());
      const again = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks });
      await as(tx, owner());
      const auditsAfter = await auditOf(tx, "attendance.recorded", [f.sessionId]);
      return { f, sheet, incomplete, nothing, saved, stored, session, audits, again, auditsAfter };
    });
    expect(out.sheet.canSave).toBe(true);
    expect(out.sheet.window.state).toBe("open");
    expect(out.sheet.session.kind).toBe("teacher");
    expect(out.sheet.rows.map((r) => [r.studentId, r.status]).sort()).toEqual(out.f.students.map((id) => [id, null]).sort());
    // UUIDs are hex and can contain "fee" by chance (a flake): strip them before looking for money words.
    const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
    expect(JSON.stringify(out.sheet).replace(UUID, "")).not.toMatch(/price|fee|tuition|vnd/i);

    expect(out.incomplete.ok).toBe(false);
    if (!out.incomplete.ok) {
      expect(out.incomplete.error.code).toBe("attendance.incomplete");
      expect(Object.keys(out.incomplete.error.fields ?? {})).toEqual([out.f.students[0]]);
    }
    expect(out.nothing[0].n).toBe(0);

    expect(errorCode(out.saved)).toBe("ok");
    if (out.saved.ok) {
      expect(out.saved.data).toMatchObject({ recorded: 3, corrected: 0, markedTaught: true, sessionStatus: "taught" });
    }
    expect(out.stored).toHaveLength(3);
    const user = ctx("teacher").userId;
    for (const r of out.stored) expect([r.recorded_by, r.updated_by, r.version]).toEqual([user, user, 1]);
    expect(out.stored.find((r) => r.student_id === out.f.students[2])?.note).toBe("Đến sau 15 phút");
    expect(out.session.status).toBe("taught");
    expect(out.session.taught_at).not.toBeNull();
    expect(out.audits).toHaveLength(1);
    expect(out.audits[0]).toMatchObject({
      entity_type: "class_session",
      entity_id: out.f.sessionId,
      actor_user_id: user,
      branch_id: B1,
      data: { classId: out.f.classId, present: 1, absent: 1, late: 1, excused: 0, markedTaught: true },
    });
    expect(JSON.stringify(out.audits[0].data)).not.toContain("15 phút");
    expect(out.again.ok && out.again.data).toMatchObject({ recorded: 0, corrected: 0, markedTaught: false });
    expect(out.auditsAfter).toHaveLength(1);
  });

  it("saved before the start (window open): kept, the session stays scheduled; a save after the start marks it taught", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: 10 });
      await as(tx, teacher());
      const early = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: allPresent(f) });
      await as(tx, owner());
      const before = await sessionRow(tx, f.sessionId);
      const firstAudit = await auditOf(tx, "attendance.recorded", [f.sessionId]);
      // Time passes: the session has started (moved 20 minutes back, as the owner).
      await tx.execute(sql`update class_session set room_id = null, starts_at = now() - interval '10 minutes', ends_at = now() + interval '80 minutes' where id = ${f.sessionId}`);
      await as(tx, teacher());
      const sheet = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const later = await saveAttendance({ tx }, teacher(), {
        sessionId: f.sessionId,
        marks: sheet.rows.map((r) => ({ studentId: r.studentId, status: r.status!, note: r.note, version: r.version })),
      });
      await as(tx, owner());
      return { early, before, firstAudit, later, after: await sessionRow(tx, f.sessionId), audits: await auditOf(tx, "attendance.recorded", [f.sessionId]) };
    });
    expect(out.early.ok && out.early.data).toMatchObject({ recorded: 3, markedTaught: false, sessionStatus: "scheduled" });
    expect(out.before.status).toBe("scheduled");
    expect(out.firstAudit[0].data).toMatchObject({ markedTaught: false, present: 3 });
    expect(out.later.ok && out.later.data).toMatchObject({ recorded: 0, corrected: 0, markedTaught: true, sessionStatus: "taught" });
    expect(out.after.status).toBe("taught");
    expect(new Date(out.after.taught_at!).getTime()).toBeGreaterThanOrEqual(new Date(out.after.starts_at).getTime());
    expect(out.audits.map((a) => a.data.markedTaught)).toEqual([false, true]);
  });
});

describe("corrections (AC5)", () => {
  it("inside the window: the teacher changes a mark; the previous value is audited; a stale version is refused", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -30 });
      await as(tx, teacher());
      await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: allPresent(f) });
      const sheet = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const marks = sheet.rows.map((r) => ({ studentId: r.studentId, status: r.status!, note: r.note, version: r.version }));
      const target = marks.findIndex((m) => m.studentId === f.students[0]);
      marks[target] = { ...marks[target], status: "excused", note: "Phụ huynh báo ốm" };
      const corrected = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks });
      // The screen still holds version 1 and changes it again: someone saved in between.
      const stale = await saveAttendance({ tx }, teacher(), {
        sessionId: f.sessionId,
        marks: marks.map((m, i) => (i === target ? { ...m, status: "absent" as const } : m)),
      });
      await as(tx, owner());
      const [row] = await rows<{ id: string; status: string; version: number }>(
        tx,
        sql`select id, status, version from attendance where class_session_id = ${f.sessionId} and student_id = ${f.students[0]}`,
      );
      return { f, corrected, stale, row, audits: await auditOf(tx, "attendance.corrected", [row.id]) };
    });
    expect(out.corrected.ok && out.corrected.data).toMatchObject({ recorded: 0, corrected: 1 });
    expect(errorCode(out.stale)).toBe("conflict.stale");
    expect(out.row).toMatchObject({ status: "excused", version: 2 });
    expect(out.audits).toHaveLength(1);
    expect(out.audits[0]).toMatchObject({
      entity_type: "attendance",
      actor_user_id: ctx("teacher").userId,
      data: { classId: out.f.classId, studentId: out.f.students[0], fields: ["status", "note"], previousStatus: "present", status: "excused", afterWindow: false },
    });
    expect(out.audits[0].data).not.toHaveProperty("reasonCode");
    expect(JSON.stringify(out.audits[0].data)).not.toContain("ốm");
  });

  it("after the window: the teacher is refused (read-only sheet); a branch manager or the owner corrects, with a reason code", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -5 * 24 * 60 });
      await recordAsOwner(tx, f);
      await as(tx, teacher());
      const teacherSheet = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const teacherSave = await saveAttendance({ tx }, teacher(), {
        sessionId: f.sessionId,
        marks: teacherSheet.rows.map((r, i) => ({ studentId: r.studentId, status: i === 0 ? ("absent" as const) : r.status!, note: r.note, version: r.version })),
      });
      // The database refuses the teacher too (attendance_update policy).
      const direct = await rows<{ id: string }>(tx, sql`update attendance set status = 'absent' where class_session_id = ${f.sessionId} returning id`);

      await as(tx, manager());
      const sheet = (await getAttendanceSheet(tx, manager(), f.sessionId))!;
      const marks = sheet.rows.map((r) => ({ studentId: r.studentId, status: r.status!, note: r.note, version: r.version }));
      marks[0] = { ...marks[0], status: "absent" };
      const noReason = await saveAttendance({ tx }, manager(), { sessionId: f.sessionId, marks });
      const withReason = await saveAttendance({ tx }, manager(), { sessionId: f.sessionId, marks, reasonCode: "late_report" });
      await as(tx, owner());
      const ownerSheet = (await getAttendanceSheet(tx, owner(), f.sessionId))!;
      const ownerMarks = ownerSheet.rows.map((r) => ({ studentId: r.studentId, status: r.status!, note: r.note, version: r.version }));
      ownerMarks[1] = { ...ownerMarks[1], status: "late" };
      const byOwner = await saveAttendance({ tx }, owner(), { sessionId: f.sessionId, marks: ownerMarks, reasonCode: "entry_error" });
      const ids = (await rows<{ id: string }>(tx, sql`select id from attendance where class_session_id = ${f.sessionId}`)).map((r) => r.id);
      return { f, teacherSheet, teacherSave, direct, sheet, noReason, withReason, byOwner, audits: await auditOf(tx, "attendance.corrected", ids), firstId: sheet.rows[0].studentId };
    });
    expect(out.teacherSheet.canSave).toBe(false);
    expect(out.teacherSheet.readOnlyReason).toBe("closed");
    expect(out.teacherSheet.window.lastEditAt).toMatchObject({ date: expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/), time: "23:59" });
    expect(errorCode(out.teacherSave)).toBe("attendance.closed");
    expect(out.direct).toEqual([]);
    expect(out.sheet.canSave).toBe(true);
    expect(out.sheet.correctionNeedsReason).toBe(true);
    expect(errorCode(out.noReason)).toBe("attendance.reason_required");
    expect(out.withReason.ok && out.withReason.data).toMatchObject({ corrected: 1, markedTaught: false });
    expect(out.byOwner.ok && out.byOwner.data).toMatchObject({ corrected: 1 });
    expect(out.audits.map((a) => [a.actor_user_id, a.data.previousStatus, a.data.status, a.data.afterWindow, a.data.reasonCode])).toEqual([
      [ctx("branch_manager").userId, "present", "absent", true, "late_report"],
      [ctx("owner").userId, "present", "late", true, "entry_error"],
    ]);
  });
});

describe("a stale save recovers after the screen re-reads the sheet (review)", () => {
  it("conflict.stale, then the merged screen (own change kept, the other change taken) saves", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -30 });
      await as(tx, teacher());
      await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: allPresent(f) });
      // The teacher's screen loads version 1 of every mark.
      const loaded = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const baseline = storedFromRows(loaded.rows);
      // Meanwhile the branch manager marks student 1 late.
      await as(tx, manager());
      const m = (await getAttendanceSheet(tx, manager(), f.sessionId))!;
      const byManager = await saveAttendance({ tx }, manager(), {
        sessionId: f.sessionId,
        marks: m.rows.map((r) => ({ studentId: r.studentId, status: r.studentId === f.students[1] ? ("late" as const) : r.status!, note: r.note, version: r.version })),
      });
      // The teacher changes student 0 and student 1 on the stale screen and saves: refused.
      await as(tx, teacher());
      const screen = new Map<string, SheetMark>(loaded.rows.map((r) => [r.studentId, { status: r.status, note: r.note ?? "" }]));
      screen.set(f.students[0], { status: "absent", note: "" });
      const toMarks = (marks: Map<string, SheetMark>, stored: ReturnType<typeof storedFromRows>) =>
        [...marks].map(([studentId, x]) => ({ studentId, status: x.status!, note: x.note || null, version: stored.get(studentId)?.version ?? null }));
      const stale = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: toMarks(screen, baseline) });
      // The screen re-reads the sheet (reloadAttendanceAction) and merges; the retry succeeds.
      const fresh = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const merged = mergeReloaded(screen, baseline, fresh.rows);
      const retry = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: toMarks(merged, storedFromRows(fresh.rows)) });
      await as(tx, owner());
      const stored = await rows<{ student_id: string; status: string }>(tx, sql`select student_id, status from attendance where class_session_id = ${f.sessionId}`);
      return { f, byManager, stale, merged, retry, stored: Object.fromEntries(stored.map((r) => [r.student_id, r.status])) };
    });
    expect(errorCode(out.byManager)).toBe("ok");
    expect(errorCode(out.stale)).toBe("conflict.stale");
    expect(out.merged.get(out.f.students[0])?.status).toBe("absent");
    expect(out.merged.get(out.f.students[1])?.status).toBe("late");
    expect(out.retry.ok && out.retry.data).toMatchObject({ corrected: 1 });
    expect(out.stored).toEqual({ [out.f.students[0]]: "absent", [out.f.students[1]]: "late", [out.f.students[2]]: "present" });
  });
});

describe("before the window (AC6)", () => {
  it("cannot be opened or saved; the sheet and the session page say when it opens", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: 7 * 24 * 60 });
      const [w] = await rows<{ opens: { date: string; time: string } }>(
        tx,
        sql`select json_build_object('date', to_char(w.opens_at at time zone 'Asia/Ho_Chi_Minh', 'DD/MM/YYYY'),
                                     'time', to_char(w.opens_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI')) as opens
              from class_session s, app_attendance_window(s.starts_at) w where s.id = ${f.sessionId}`,
      );
      await as(tx, teacher());
      const sheet = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const save = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: allPresent(f) });
      const window = await getAttendanceWindow(tx, teacher(), f.sessionId);
      await as(tx, manager());
      const managerSave = await saveAttendance({ tx }, manager(), { sessionId: f.sessionId, marks: allPresent(f) });
      return { opens: w.opens, sheet, save, window, managerSave };
    });
    expect(out.sheet.canSave).toBe(false);
    expect(out.sheet.readOnlyReason).toBe("not_open");
    expect(out.sheet.window).toMatchObject({ state: "before", opensAt: out.opens });
    expect(out.save.ok).toBe(false);
    if (!out.save.ok) expect(out.save.error).toEqual({ code: "attendance.not_open", meta: out.opens });
    expect(out.window).toEqual({ state: "before", opensAt: out.opens, recorded: false });
    expect(errorCode(out.managerSave)).toBe("attendance.not_open");
  });
});

describe("who may see and write (AC7, defaults rows 40 and 42)", () => {
  it("another teacher's session, another branch's, another center's: not found", async () => {
    const out = await rolledBack(async (tx) => {
      const other = await fixture(tx, { teacherId: T2.id, startsIn: -30 });
      const branch2 = await fixture(tx, { teacherId: T3.id, branchId: B2, startsIn: -30 });
      await as(tx, teacher());
      const r = {
        otherSheet: await getAttendanceSheet(tx, teacher(), other.sessionId),
        otherSave: await saveAttendance({ tx }, teacher(), { sessionId: other.sessionId, marks: allPresent(other) }),
        teacherBranch2: await getAttendanceSheet(tx, teacher(), branch2.sessionId),
      };
      await as(tx, manager());
      const managerSheet = await getAttendanceSheet(tx, manager(), branch2.sessionId);
      const managerSave = await saveAttendance({ tx }, manager(), { sessionId: branch2.sessionId, marks: allPresent(branch2) });
      const sales2 = ctx("sales"); // branch 2 only
      await as(tx, sales2);
      const salesOther = await getAttendanceSheet(tx, sales2, other.sessionId);
      const centerB = ctx("owner", B);
      await as(tx, centerB);
      const otherCenter = await getAttendanceSheet(tx, centerB, other.sessionId);
      const otherCenterSave = await saveAttendance({ tx }, centerB, { sessionId: other.sessionId, marks: allPresent(other) });
      await as(tx, owner());
      const written = await rows<{ n: number }>(tx, sql`select count(*)::int as n from attendance where class_session_id in (${other.sessionId}, ${branch2.sessionId})`);
      return { ...r, managerSheet, managerSave, salesOther, otherCenter, otherCenterSave, written: written[0].n };
    });
    expect(out.otherSheet).toBeNull();
    expect(errorCode(out.otherSave)).toBe("not_found");
    expect(out.teacherBranch2).toBeNull();
    expect(out.managerSheet).toBeNull();
    expect(errorCode(out.managerSave)).toBe("not_found");
    expect(out.salesOther).toBeNull();
    expect(out.otherCenter).toBeNull();
    expect(errorCode(out.otherCenterSave)).toBe("not_found");
    expect(out.written).toBe(0);
  });

  it("sales, accountant and HR read the saved attendance of their branches without notes and are refused writes (403)", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -60 });
      await as(tx, owner());
      const note = "Nghỉ ốm (ghi chú mẫu)";
      await saveAttendance({ tx }, owner(), { sessionId: f.sessionId, marks: allPresent(f).map((x, i) => (i === 0 ? { ...x, note } : x)) });
      const noteReaders: Record<string, AttendanceSheet | null> = {};
      for (const [name, c] of [["owner", owner()], ["branch_manager", manager()], ["teacher", teacher()]] as const) {
        await as(tx, c);
        noteReaders[name] = await getAttendanceSheet(tx, c, f.sessionId);
      }
      const result: Record<string, { sheet: AttendanceSheet | null; refusal: ForbiddenError }> = {};
      for (const role of ["accountant", "hr", "sales"] as const) {
        const c = role === "sales" ? ctx("sales", A, { branchIds: [B1] }) : ctx(role, A, { branchIds: [B1] });
        await as(tx, c);
        result[role] = {
          sheet: await getAttendanceSheet(tx, c, f.sessionId),
          refusal: await refusal(saveAttendance({ tx }, c, { sessionId: f.sessionId, marks: allPresent(f) })),
        };
      }
      // The database refuses them as well.
      await as(tx, ctx("accountant", A, { branchIds: [B1] }));
      const direct = await rows<{ id: string }>(tx, sql`update attendance set status = 'absent' where class_session_id = ${f.sessionId} returning id`);
      return { result, direct, noteReaders, note };
    });
    // Notes (minors' data, defaults row 92): the owner, the branch manager and the session's
    // teacher read them; sales, accountant and HR get none from the server.
    for (const [name, sheet] of Object.entries(out.noteReaders)) {
      expect(sheet?.notesVisible, name).toBe(true);
      expect(sheet?.rows.map((x) => x.note).filter(Boolean), name).toEqual([out.note]);
    }
    for (const role of ["accountant", "hr", "sales"] as const) {
      const r = out.result[role];
      expect(r.sheet?.canSave, role).toBe(false);
      expect(r.sheet?.readOnlyReason, role).toBe("role");
      expect(r.sheet?.rows.map((x) => x.status), role).toEqual(["present", "present", "present"]);
      expect(r.sheet?.notesVisible, role).toBe(false);
      expect(r.sheet?.rows.map((x) => x.note), role).toEqual([null, null, null]);
      expect(JSON.stringify(r.sheet), role).not.toContain("ốm");
      expect(r.refusal.permission).toBe("attendance.write");
      expect(r.refusal.reason).toBe("role");
    }
    expect(out.direct).toEqual([]);
  });

  it("the substitute records the session; the class teacher it replaces reads it only (403 on save)", async () => {
    const out = await rolledBack(async (tx) => {
      const covered = await fixture(tx, { teacherId: T2.id, substituteId: T1.id, startsIn: -30 });
      const replaced = await fixture(tx, { teacherId: T1.id, substituteId: T2.id, startsIn: -30 });
      await as(tx, teacher());
      const subSheet = (await getAttendanceSheet(tx, teacher(), covered.sessionId))!;
      const subSave = await saveAttendance({ tx }, teacher(), { sessionId: covered.sessionId, marks: allPresent(covered) });
      const replacedSheet = (await getAttendanceSheet(tx, teacher(), replaced.sessionId))!;
      const replacedRefusal = await refusal(saveAttendance({ tx }, teacher(), { sessionId: replaced.sessionId, marks: allPresent(replaced) }));
      await as(tx, owner());
      return { subSheet, subSave, replacedSheet, replacedRefusal, covered: await sessionRow(tx, covered.sessionId) };
    });
    expect(out.subSheet.session.kind).toBe("substitute");
    expect(out.subSheet.canSave).toBe(true);
    expect(out.subSave.ok && out.subSave.data).toMatchObject({ recorded: 3, markedTaught: true });
    expect(out.covered.status).toBe("taught");
    expect(out.replacedSheet).toMatchObject({ canSave: false, readOnlyReason: "replaced" });
    expect(out.replacedSheet.session.kind).toBe("replaced");
    expect(out.replacedRefusal.reason).toBe("own");
  });

  it("a cancelled session takes no attendance", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -30, status: "cancelled" });
      await as(tx, teacher());
      return { sheet: (await getAttendanceSheet(tx, teacher(), f.sessionId))!, save: await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: allPresent(f) }) };
    });
    expect(out.sheet.readOnlyReason).toBe("cancelled");
    expect(errorCode(out.save)).toBe("attendance.session_cancelled");
  });

  it("a mark for a student not on the roster, or a duplicate student, is refused", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -30 });
      const g = await fixture(tx, { teacherId: T1.id, startsIn: -30, count: 1 });
      await as(tx, teacher());
      return {
        foreign: await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: [...allPresent(f), ...allPresent(g)] }),
        duplicate: await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: [...allPresent(f), allPresent(f)[0]] }),
      };
    });
    expect(errorCode(out.foreign)).toBe("attendance.roster_changed");
    expect(errorCode(out.duplicate)).toBe("validation.invalid");
  });
});

describe("nothing half-saved (AC8)", () => {
  it("a failure while marking the session taught leaves no attendance, no audit entry and the session scheduled", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -30 });
      await as(tx, teacher());
      // The connection drops at the last write of the savepoint (marking the session taught).
      const failing = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== "transaction") return Reflect.get(target, prop, receiver);
          return (fn: (sp: Tx) => Promise<unknown>) =>
            target.transaction((sp) =>
              fn(
                new Proxy(sp, {
                  get(t, p, r) {
                    if (p !== "update") return Reflect.get(t, p, r);
                    return (table: unknown) => {
                      if (table === classSession) throw new Error("connection lost");
                      return t.update(table as never);
                    };
                  },
                }),
              ),
            );
        },
      });
      let thrown: unknown = null;
      try {
        await saveAttendance({ tx: failing }, teacher(), { sessionId: f.sessionId, marks: allPresent(f) });
      } catch (e) {
        thrown = e;
      }
      await as(tx, owner());
      const n = await rows<{ n: number }>(tx, sql`select count(*)::int as n from attendance where class_session_id = ${f.sessionId}`);
      // The retry (same marks, no versions) then saves everything.
      await as(tx, teacher());
      const retry = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks: allPresent(f) });
      await as(tx, owner());
      return {
        thrown,
        n: n[0].n,
        audits: await auditOf(tx, "attendance.recorded", [f.sessionId]),
        retry,
        session: await sessionRow(tx, f.sessionId),
      };
    });
    expect((out.thrown as Error).message).toBe("connection lost");
    expect(out.n).toBe(0);
    expect(out.retry.ok && out.retry.data).toMatchObject({ recorded: 3, markedTaught: true });
    expect(out.audits).toHaveLength(1);
    expect(out.session.status).toBe("taught");
  });
});

describe("announced absences pre-mark the sheet (#438, #96 AC2)", () => {
  it("pre-marks a recorded absence as excused for the teacher, ignores a needs_review one, keeps a saved mark, and queues no absent notice", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await fixture(tx, { teacherId: T1.id, startsIn: -60 });
      const [announced, review, plain] = f.students;
      await as(tx, owner());
      await tx.execute(sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
        select ${A.id}, ${B1}, ${announced}, (s.starts_at at time zone t.time_zone)::date, (s.starts_at at time zone t.time_zone)::date, 'Ốm (mẫu)', 'staff', 'recorded'
          from class_session s join tenant t on t.id = s.tenant_id where s.id = ${f.sessionId}`);
      await tx.execute(sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
        select ${A.id}, ${B1}, ${review}, (s.starts_at at time zone t.time_zone)::date, (s.starts_at at time zone t.time_zone)::date, null, 'zalo', 'needs_review'
          from class_session s join tenant t on t.id = s.tenant_id where s.id = ${f.sessionId}`);
      await as(tx, teacher());
      const before = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      const marks = f.students.map((studentId) => ({ studentId, status: studentId === plain ? ("present" as const) : studentId === announced ? ("excused" as const) : ("late" as const), note: null, version: null }));
      const saved = await saveAttendance({ tx }, teacher(), { sessionId: f.sessionId, marks });
      const after = (await getAttendanceSheet(tx, teacher(), f.sessionId))!;
      await as(tx, owner());
      const notices = await rows<{ n: number }>(tx, sql`select count(*)::int as n from message where related_id = ${f.sessionId} and message_type = 'absent_notice'`);
      return { before, saved, after, announced, review, plain, notices };
    });
    const by = (s: AttendanceSheet, id: string) => s.rows.find((r) => r.studentId === id)!;
    expect(by(out.before, out.announced)).toMatchObject({ status: "excused", version: null, announced: true });
    expect(by(out.before, out.review)).toMatchObject({ status: null, announced: false });
    expect(by(out.before, out.plain)).toMatchObject({ status: null, announced: false });
    expect(out.saved.ok).toBe(true);
    // Saved marks win: the announced student keeps the stored excused mark with a version.
    expect(by(out.after, out.announced)).toMatchObject({ status: "excused", version: 1, announced: true });
    expect(by(out.after, out.plain)).toMatchObject({ status: "present", announced: false });
    expect(out.notices[0].n).toBe(0);
  });

  it("a read-only sheet (window closed) does not pre-mark; a branch manager and the owner get the pre-mark", async () => {
    const out = await rolledBack(async (tx) => {
      const old = await fixture(tx, { teacherId: T1.id, startsIn: -5 * 24 * 60 });
      const open = await fixture(tx, { teacherId: T1.id, startsIn: -60 });
      await as(tx, owner());
      for (const f of [old, open]) {
        await tx.execute(sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
          select ${A.id}, ${B1}, ${f.students[0]}, (s.starts_at at time zone t.time_zone)::date, (s.starts_at at time zone t.time_zone)::date, 'Ốm (mẫu)', 'staff', 'recorded'
            from class_session s join tenant t on t.id = s.tenant_id where s.id = ${f.sessionId}`);
      }
      await as(tx, teacher());
      const closed = (await getAttendanceSheet(tx, teacher(), old.sessionId))!;
      await as(tx, manager());
      const byManager = (await getAttendanceSheet(tx, manager(), open.sessionId))!;
      await as(tx, owner());
      const byOwner = (await getAttendanceSheet(tx, owner(), open.sessionId))!;
      return { closed, byManager, byOwner, first: old.students[0], firstOpen: open.students[0] };
    });
    expect(out.closed.readOnlyReason).toBe("closed");
    expect(out.closed.rows.find((r) => r.studentId === out.first)).toMatchObject({ status: null, announced: false });
    for (const s of [out.byManager, out.byOwner]) {
      expect(s.rows.find((r) => r.studentId === out.firstOpen)).toMatchObject({ status: "excused", version: null, announced: true });
    }
  });
});
