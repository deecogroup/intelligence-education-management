// Announced absences recorded by staff (issue #96): the service against the seeded database as
// the APP role (iem_app). Every test runs in a transaction that is rolled back. The clock is
// fixed (deps.now) before the seeded classes start, so every seeded session is still ahead.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { absenceReport, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { deleteAbsence, listStudentAbsences, recordAbsence } from "@/features/absences/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, TB] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): PermissionContext & { branchIds: string[] } => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});

const SCHED = A.records.schedule;
const localDay = (iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** A branch-1 student on a roster, and its class's scheduled sessions. Its seeded absence reports
 * (if any) are removed at the start of each test (`fresh`), so counts start at zero. */
const ROSTER = SCHED.classEnrolments.find((ce) => ce.branchId === B1 && ce.leftOn === null)!;
const SESSIONS = SCHED.sessions.filter((s) => s.classId === ROSTER.classId && s.status === "scheduled").sort((a, b) => a.startsAt.localeCompare(b.startsAt));
const DAY1 = localDay(SESSIONS[0].startsAt);
const DAY2 = localDay(SESSIONS[1].startsAt);
const STUDENT = ROSTER.studentId;
const OTHER_BRANCH_STUDENT = A.records.students.find((s) => s.branchId !== B1)!;
const NOW = () => new Date("2026-10-01T03:00:00Z");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(c: PermissionContext & { branchIds: string[] }, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withTenant(
    c,
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}

const fresh = (tx: Tx) => tx.delete(absenceReport).where(eq(absenceReport.studentId, STUDENT));
const reportsOf = (tx: Tx) => tx.select().from(absenceReport).where(eq(absenceReport.studentId, STUDENT));
/** The audit rows of `action` on one report, oldest first (bigint id order). */
const auditOf = (tx: Tx, action: string, id: string) =>
  tx.execute(sql`select entity_id, data from audit_log where action = ${action} and entity_id = ${id} order by id`) as unknown as Promise<
    { entity_id: string; data: Record<string, unknown> }[]
  >;

describe("recordAbsence (AC1, AC4)", () => {
  it("the fixture has a roster student with two scheduled sessions on different days", () => {
    expect(SESSIONS.length).toBeGreaterThan(1);
    expect(DAY1 < DAY2).toBe(true);
  });

  it.each(["owner", "branch_manager"] as const)("%s records a one-day absence and sees the lesson it covers", async (role) => {
    await inRollback(ctx(role), async (tx) => {
      await fresh(tx);
      const r = await recordAbsence({ tx, now: NOW }, ctx(role), { studentId: STUDENT, fromDate: DAY1, reason: "  Đi khám bệnh (mẫu) " });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.sessions.map((s) => s.id)).toEqual([SESSIONS[0].id]);
      const rows = await reportsOf(tx);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: r.data.id, fromDate: DAY1, toDate: DAY1, reason: "Đi khám bệnh (mẫu)", source: "staff", status: "recorded", branchId: B1 });
      expect(rows[0].recordedBy).toBe(user(role).id);
      const audit = await auditOf(tx, "absence.recorded", r.data.id);
      expect(audit).toHaveLength(1);
      expect(audit.at(-1)!.data).toEqual({ studentId: STUDENT, fromDate: DAY1, toDate: DAY1, mergedCount: 0, mergedIds: [], lessonCount: 1 });
    });
  });

  it("the teacher's pre-fill (app_session_absences) shows the student as excused", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      await fresh(tx);
      await recordAbsence({ tx, now: NOW }, ctx("branch_manager"), { studentId: STUDENT, fromDate: DAY1, reason: "Ốm (mẫu)" });
      const rows = (await tx.execute(sql`select student_id from app_session_absences(${SESSIONS[0].id}::uuid)`)) as unknown as { student_id: string }[];
      expect(rows.map((x) => x.student_id)).toContain(STUDENT);
    });
  });

  it("sales records an absence for a student of its own branch", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const r = await recordAbsence({ tx, now: NOW }, ctx("sales"), { studentId: OTHER_BRANCH_STUDENT.id, fromDate: "2027-02-01", reason: "Ốm (mẫu)" });
      expect(r.ok).toBe(true);
    });
  });

  it("merges a range that overlaps or touches an earlier one into one report", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      await fresh(tx);
      const deps = { tx, now: NOW };
      const first = await recordAbsence(deps, ctx("branch_manager"), { studentId: STUDENT, fromDate: DAY1, toDate: DAY1, reason: "Ốm (mẫu)" });
      // Touching: starts the day after the first ends.
      const second = await recordAbsence(deps, ctx("branch_manager"), { studentId: STUDENT, fromDate: addDays(DAY1, 1), toDate: DAY2, reason: "Về quê (mẫu)" });
      expect(first.ok && second.ok).toBe(true);
      if (!first.ok || !second.ok) return;
      expect(second.data.id).toBe(first.data.id);
      expect([first.data.merged, second.data.merged]).toEqual([false, true]);
      const rows = await reportsOf(tx);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ fromDate: DAY1, toDate: DAY2, reason: "Ốm (mẫu) / Về quê (mẫu)" });
      expect(second.data.sessions.map((s) => s.id)).toEqual(expect.arrayContaining([SESSIONS[0].id, SESSIONS[1].id]));
      const audit = await auditOf(tx, "absence.recorded", first.data.id);
      expect(audit.map((a) => a.data.mergedCount)).toEqual([0, 1]);
      expect(audit.at(-1)!.data.mergedIds).toEqual([]);
      expect(audit.at(-1)!.data).toMatchObject({ fromDate: DAY1, toDate: DAY2 });
    });
  });

  it("joins two separate reports when a new range bridges them", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await fresh(tx);
      const deps = { tx, now: NOW };
      await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: "2027-03-01", reason: "A (mẫu)" });
      await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: "2027-03-10", reason: "B (mẫu)" });
      expect(await reportsOf(tx)).toHaveLength(2);
      const r = await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: "2027-03-02", toDate: "2027-03-09", reason: "A (mẫu)" });
      expect(r.ok).toBe(true);
      const rows = await reportsOf(tx);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ fromDate: "2027-03-01", toDate: "2027-03-10", reason: "A (mẫu) / B (mẫu)" });
      if (!r.ok) return;
      const audit = await auditOf(tx, "absence.recorded", r.data.id);
      expect(audit.at(-1)!.data).toMatchObject({ mergedCount: 2, mergedIds: [expect.any(String)] });
    });
  });

  it("refuses an end before the start, a range over 62 days and a missing reason", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await fresh(tx);
      const deps = { tx, now: NOW };
      const back = await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: DAY2, toDate: DAY1, reason: "x" });
      expect(back).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { toDate: "absences.invalid_range" } } });
      const long = await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: "2027-01-01", toDate: "2027-03-04", reason: "x" });
      expect(long).toMatchObject({ ok: false, error: { fields: { toDate: "absences.range_too_long" } } });
      const noReason = await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: DAY1, reason: "   " });
      expect(noReason.ok).toBe(false);
      expect(await reportsOf(tx)).toHaveLength(0);
    });
  });

  it("refuses a start before today (tenant time zone)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await fresh(tx);
      const later = () => new Date(`${DAY2}T05:00:00Z`);
      const r = await recordAbsence({ tx, now: later }, ctx("owner"), { studentId: STUDENT, fromDate: DAY1, toDate: DAY2, reason: "x" });
      expect(r).toMatchObject({ ok: false, error: { fields: { fromDate: "absences.in_past" } } });
    });
  });

  it("does not merge into a report from the portal or Zalo, nor one needing review", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await fresh(tx);
      await tx.insert(absenceReport).values([
        { tenantId: A.id, branchId: B1, studentId: STUDENT, fromDate: "2027-04-01", toDate: "2027-04-02", reason: "Zalo (mẫu)", source: "zalo", status: "recorded" },
        { tenantId: A.id, branchId: B1, studentId: STUDENT, fromDate: "2027-04-03", toDate: "2027-04-03", reason: null, source: "staff", status: "needs_review" },
      ]);
      const r = await recordAbsence({ tx, now: NOW }, ctx("owner"), { studentId: STUDENT, fromDate: "2027-04-02", toDate: "2027-04-03", reason: "Staff (mẫu)" });
      expect(r).toMatchObject({ ok: true, data: { merged: false } });
      expect(await reportsOf(tx)).toHaveLength(3);
    });
  });

  it("a user of another center cannot reach the student", async () => {
    const owner = TB.users.find((u) => u.role === "owner")!;
    const c = { tenantId: TB.id, userId: owner.id, role: "owner" as const, branchIds: TB.branches.map((b) => b.id) };
    await inRollback(c, async (tx) => {
      const r = await recordAbsence({ tx, now: NOW }, c, { studentId: STUDENT, fromDate: DAY1, reason: "x" });
      expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
      const seeded = SCHED.absenceReports[0];
      const d = await deleteAbsence({ tx, now: NOW }, c, { id: seeded.id, studentId: seeded.studentId, version: 1 });
      expect(d).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it.each(["accountant", "hr", "teacher"] as const)("%s cannot record an absence", async (role) => {
    await inRollback(ctx(role), async (tx) => {
      await fresh(tx);
      await expect(recordAbsence({ tx, now: NOW }, ctx(role), { studentId: STUDENT, fromDate: DAY1, reason: "x" })).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("a student of a branch the user does not hold is not found", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const r = await recordAbsence({ tx, now: NOW }, ctx("branch_manager"), { studentId: OTHER_BRANCH_STUDENT.id, fromDate: DAY1, reason: "x" });
      expect(r).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("deleteAbsence (AC5) and listStudentAbsences", () => {
  it("deletes an upcoming report and audits it", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      await fresh(tx);
      const deps = { tx, now: NOW };
      const r = await recordAbsence(deps, ctx("branch_manager"), { studentId: STUDENT, fromDate: DAY1, reason: "Ốm (mẫu)" });
      if (!r.ok) throw new Error("record failed");
      const list = await listStudentAbsences(deps, ctx("branch_manager"), STUDENT);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id: r.data.id, upcoming: true });
      expect(list[0].sessions.map((s) => s.id)).toEqual([SESSIONS[0].id]);
      const d = await deleteAbsence(deps, ctx("branch_manager"), { id: r.data.id, studentId: STUDENT, version: 1 });
      expect(d.ok).toBe(true);
      expect(await reportsOf(tx)).toHaveLength(0);
      const audit = await auditOf(tx, "absence.deleted", r.data.id);
      expect(audit.at(-1)).toMatchObject({ entity_id: r.data.id, data: { studentId: STUDENT, fromDate: DAY1, toDate: DAY1 } });
    });
  });

  it("refuses a stale delete (the report was widened by a merge since it was loaded) and a portal report", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await fresh(tx);
      const deps = { tx, now: NOW };
      const r = await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: "2027-05-10", reason: "A (mẫu)" });
      if (!r.ok) throw new Error("record failed");
      await recordAbsence(deps, ctx("owner"), { studentId: STUDENT, fromDate: "2027-05-11", reason: "B (mẫu)" });
      const stale = await deleteAbsence(deps, ctx("owner"), { id: r.data.id, studentId: STUDENT, version: 1 });
      expect(stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      const ok = await deleteAbsence(deps, ctx("owner"), { id: r.data.id, studentId: STUDENT, version: 2 });
      expect(ok.ok).toBe(true);
      const [portal] = await tx
        .insert(absenceReport)
        .values({ tenantId: A.id, branchId: B1, studentId: STUDENT, fromDate: "2027-05-20", toDate: "2027-05-20", reason: null, source: "zalo", status: "needs_review" })
        .returning();
      const d = await deleteAbsence(deps, ctx("owner"), { id: portal.id, studentId: STUDENT, version: portal.version });
      expect(d).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("refuses to delete a report whose first day has come", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await fresh(tx);
      const r = await recordAbsence({ tx, now: NOW }, ctx("owner"), { studentId: STUDENT, fromDate: DAY1, toDate: DAY2, reason: "x" });
      if (!r.ok) throw new Error("record failed");
      const onTheDay = () => new Date(`${DAY1}T05:00:00Z`);
      const d = await deleteAbsence({ tx, now: onTheDay }, ctx("owner"), { id: r.data.id, studentId: STUDENT, version: 1 });
      expect(d).toMatchObject({ ok: false, error: { code: "absences.already_started" } });
      const list = await listStudentAbsences({ tx, now: onTheDay }, ctx("owner"), STUDENT);
      expect(list[0]).toMatchObject({ id: r.data.id, upcoming: false });
      expect(await reportsOf(tx)).toHaveLength(1);
    });
  });

  it("a report of another student is not found", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await fresh(tx);
      const seeded = SCHED.absenceReports.find((x) => x.studentId !== STUDENT)!;
      const d = await deleteAbsence({ tx, now: NOW }, ctx("owner"), { id: seeded.id, studentId: STUDENT, version: 1 });
      expect(d).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("a branch-1 manager cannot delete a branch-2 report", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const b2 = SCHED.absenceReports.find((x) => x.branchId !== B1)!;
      const d = await deleteAbsence({ tx, now: NOW }, ctx("branch_manager"), { id: b2.id, studentId: b2.studentId, version: 1 });
      expect(d).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("the accountant cannot delete", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const seeded = SCHED.absenceReports[0];
      await expect(deleteAbsence({ tx, now: NOW }, ctx("accountant"), { id: seeded.id, studentId: seeded.studentId, version: 1 })).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});
