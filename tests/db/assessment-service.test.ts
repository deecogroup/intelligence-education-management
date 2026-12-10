// Class test sheets and scores, service level (issue #173): createSheet / updateSheet / deleteSheet /
// saveResults / getSheet / listStudentAssessments as each role against the real policies, triggers
// and the score sheet reader (migration 0116). AC1 (add a sheet, enter score, level and comment per
// roster student), AC2 (a score outside the scale is refused, nothing stored), AC3 (the profile list:
// student-records roles of the branch, HR none), AC4 (another teacher's class is not found). Every
// case runs in a rolled-back transaction: no class_assessment.* audit row is ever committed (the
// migration rollback tests refuse while one exists).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { UserContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createSheet, deleteSheet, getSheet, listSheets, listStudentAssessments, saveResults, updateSheet } from "@/features/assessments/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const ctxOf = (role: StaffRole): UserContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};
const TEACHER_PROFILE = sc.teachers.find((x) => x.appUserId === ctxOf("teacher").userId)!;
const taughtBy = (classId: string) =>
  sc.classes.find((c) => c.id === classId)!.teacherId === TEACHER_PROFILE.id ||
  sc.sessions.some((s) => s.classId === classId && (s.teacherId === TEACHER_PROFILE.id || s.substituteTeacherId === TEACHER_PROFILE.id));
const MINE = sc.classes.find((c) => c.teacherId === TEACHER_PROFILE.id && c.branchId === B1 && sc.classEnrolments.some((ce) => ce.classId === c.id && ce.leftOn === null))!;
const OTHERS = sc.classes.find((c) => !taughtBy(c.id) && sc.classEnrolments.some((ce) => ce.classId === c.id))!;
const B2_CLASS = sc.classes.find((c) => c.branchId === B2)!;
const PLACE = sc.classEnrolments.find((ce) => ce.classId === MINE.id && ce.leftOn === null)!;
const DAY = PLACE.joinedOn;
/** A second student of the class's branch and course (an enrolment of the seed, not yet on this roster). */
const SECOND = A.records.enrolments.find(
  (e) => e.branchId === MINE.branchId && e.courseId === (MINE as { courseId: string }).courseId && e.studentId !== PLACE.studentId && !sc.classEnrolments.some((ce) => ce.enrolmentId === e.id),
)!;
const [S1, S2] = [PLACE.studentId, SECOND.studentId];
const STUDENTS = [S1, S2];

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await withTenant(
      ctxOf("owner"),
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
const run = async <T>(tx: Tx, c: UserContext, fn: () => Promise<T>): Promise<T> => {
  await setRequestContext(tx, c);
  return fn();
};
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

const sheetInput = (classId = MINE.id, over: Record<string, unknown> = {}) => ({ classId, kind: "mid_course", assessedOn: DAY, maxScore: "10", scale: "Thang điểm 10 (mẫu)", ...over });
/** Puts the second student on the teacher's class roster from the test day (inside the rolled-back transaction). */
const placed = new WeakSet<Tx>();
const placeSecond = async (tx: Tx) => {
  if (placed.has(tx)) return;
  placed.add(tx);
  await setRequestContext(tx, ctxOf("owner"));
  await tx.execute(
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${MINE.branchId}, ${MINE.id}, ${SECOND.id}, ${SECOND.studentId}, ${DAY}::date)`,
  );
};
const make = async (tx: Tx, role: StaffRole = "teacher", classId = MINE.id, over: Record<string, unknown> = {}) => {
  if (classId === MINE.id) await placeSecond(tx);
  const c = ctxOf(role);
  const r = await run(tx, c, () => createSheet({ tx }, c, sheetInput(classId, over)));
  if (!r.ok) throw new Error(`createSheet failed: ${r.error.code}`);
  return r.data.id;
};
const rowFor = (view: NonNullable<Awaited<ReturnType<typeof getSheet>>>, studentId: string) => view.rows.find((r) => r.studentId === studentId)!;
const form = (view: NonNullable<Awaited<ReturnType<typeof getSheet>>>, studentId: string, o: { score?: string; level?: string; comment?: string }) => {
  const r = rowFor(view, studentId);
  return { studentId, assessmentId: r.assessmentId, version: r.version, score: o.score ?? "", level: o.level ?? "", comment: o.comment ?? "" };
};
const save = (tx: Tx, role: StaffRole, sheetId: string, rowsIn: unknown[]) => {
  const c = ctxOf(role);
  return run(tx, c, () => saveResults({ tx }, c, { sheetId, rows: rowsIn }));
};
const view = (tx: Tx, role: StaffRole, sheetId: string) => {
  const c = ctxOf(role);
  return run(tx, c, () => getSheet(tx, c, sheetId));
};
const audits = (tx: Tx, entityId: string) =>
  run(tx, ctxOf("owner"), () =>
    rows<{ action: string; data: Record<string, unknown>; branch_id: string }>(tx, sql`select action, data, branch_id from audit_log where entity_id = ${entityId} and action like 'class_assessment.%' order by id`),
  );
async function refused<T>(p: Promise<T>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return e instanceof ForbiddenError;
  }
}

describe("add a sheet (AC1, AC4)", () => {
  it("the teacher of the class adds a sheet; audited with the class's branch and no label", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v = await view(tx, "teacher", id);
      expect(v?.sheet).toMatchObject({ kind: "mid_course", assessedOn: DAY, maxScore: "10.00", scale: "Thang điểm 10 (mẫu)", canChange: true, resultCount: 0 });
      expect(v?.cls.code).toBe(MINE.code);
      const [entry, ...rest] = await audits(tx, id);
      expect(rest).toEqual([]);
      expect(entry).toMatchObject({ action: "class_assessment.created", branch_id: B1, data: { classId: MINE.id, kind: "mid_course", assessedOn: DAY, maxScore: "10.00" } });
      expect(JSON.stringify(entry.data)).not.toContain("Thang");
    });
  });

  it("owner and branch manager add sheets; sales and the accountant cannot (403); HR cannot (403)", async () => {
    await rolledBack(async (tx) => {
      await make(tx, "owner");
      await make(tx, "branch_manager");
      for (const role of ["sales", "accountant", "hr"] as const) {
        const c = ctxOf(role);
        expect(await refused(run(tx, c, () => createSheet({ tx }, c, sheetInput()))), role).toBe(true);
      }
    });
  });

  it("another teacher's class and another branch's class are not found", async () => {
    await rolledBack(async (tx) => {
      const t = ctxOf("teacher");
      expect(await run(tx, t, () => createSheet({ tx }, t, sheetInput(OTHERS.id)))).toEqual({ ok: false, error: { code: "not_found" } });
      const bm = ctxOf("branch_manager");
      expect(await run(tx, bm, () => createSheet({ tx }, bm, sheetInput(B2_CLASS.id)))).toEqual({ ok: false, error: { code: "not_found" } });
    });
  });

  it("refuses a top score of 0 or with 3 decimals and a blank label, naming the fields", async () => {
    await rolledBack(async (tx) => {
      const t = ctxOf("teacher");
      const bad = await run(tx, t, () => createSheet({ tx }, t, sheetInput(MINE.id, { maxScore: "0", scale: " " })));
      expect(bad).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { maxScore: "assessments.max_invalid", scale: "validation.required" } } });
      const dec = await run(tx, t, () => createSheet({ tx }, t, sheetInput(MINE.id, { maxScore: "10,555" })));
      expect(dec).toMatchObject({ ok: false, error: { fields: { maxScore: "assessments.max_invalid" } } });
    });
  });
});

describe("enter scores (AC1, AC2)", () => {
  it("saves score, level and comment per roster student: stored copies of the sheet, one audit entry with counts only", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v0 = (await view(tx, "teacher", id))!;
      expect(v0.rows.map((r) => r.studentId).sort()).toEqual([...STUDENTS].sort());
      expect(v0.canSave).toBe(true);
      const r = await save(tx, "teacher", id, [form(v0, S1, { score: "8,5", level: "B1", comment: "Tiến bộ tốt (mẫu)" }), form(v0, S2, { score: "10" })]);
      expect(r).toMatchObject({ ok: true, data: { added: 2, changed: 0, removed: 0 } });
      const stored = await rows<{ score: string; max_score: string; kind: string; class_id: string; class_assessment_id: string; level: string | null; teacher_comment: string | null }>(
        tx,
        sql`select score, max_score, kind, class_id, class_assessment_id, level, teacher_comment from assessment where class_assessment_id = ${id} order by score`,
      );
      expect(stored).toEqual([
        { score: "8.50", max_score: "10.00", kind: "mid_course", class_id: MINE.id, class_assessment_id: id, level: "B1", teacher_comment: "Tiến bộ tốt (mẫu)" },
        { score: "10.00", max_score: "10.00", kind: "mid_course", class_id: MINE.id, class_assessment_id: id, level: null, teacher_comment: null },
      ]);
      const saved = (await audits(tx, id)).filter((a) => a.action === "class_assessment.results_saved");
      expect(saved).toHaveLength(1);
      expect(saved[0].data).toMatchObject({ addedCount: 2, changedCount: 0, removedCount: 0, classId: MINE.id });
      expect(JSON.stringify(saved[0].data)).not.toMatch(/8[.,]5|B1|Tiến bộ|Thang/);
      expect(JSON.stringify(saved[0].data)).not.toContain(S1);
    });
  });

  it("refuses a score outside the scale, naming the row, and stores nothing (AC2)", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v0 = (await view(tx, "teacher", id))!;
      for (const score of ["10,01", "11", "-1", "abc", "7,555"]) {
        const r = await save(tx, "teacher", id, [form(v0, S1, { score })]);
        expect(r, score).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { [`${S1}.score`]: expect.stringMatching(/^assessments\.score_/) } } });
      }
      // One bad row refuses the whole save, the good row too.
      const mixed = await save(tx, "teacher", id, [form(v0, S1, { score: "9" }), form(v0, S2, { score: "12" })]);
      expect(mixed.ok).toBe(false);
      expect((await rows(tx, sql`select 1 from assessment where class_assessment_id = ${id}`)).length).toBe(0);
      expect((await audits(tx, id)).some((a) => a.action === "class_assessment.results_saved")).toBe(false);
      // The top of the scale is allowed.
      expect((await save(tx, "teacher", id, [form(v0, S1, { score: "10" })])).ok).toBe(true);
    });
  });

  it("updates with a version check, removes a cleared row, and a repeated save writes nothing", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v0 = (await view(tx, "teacher", id))!;
      await save(tx, "teacher", id, [form(v0, S1, { score: "6", level: "A2" }), form(v0, S2, { score: "7" })]);
      const v1 = (await view(tx, "teacher", id))!;
      expect(rowFor(v1, S1)).toMatchObject({ score: "6.00", level: "A2", version: 1 });
      // Same content again: nothing changes, no new audit entry.
      const again = await save(tx, "teacher", id, [form(v1, S1, { score: "6", level: "A2" })]);
      expect(again).toMatchObject({ ok: true, data: { added: 0, changed: 0, removed: 0 } });
      expect((await audits(tx, id)).filter((a) => a.action === "class_assessment.results_saved")).toHaveLength(1);
      // Change one, clear the other.
      const r = await save(tx, "teacher", id, [form(v1, S1, { score: "6,5", level: "A2" }), form(v1, S2, {})]);
      expect(r).toMatchObject({ ok: true, data: { added: 0, changed: 1, removed: 1 } });
      const v2 = (await view(tx, "teacher", id))!;
      expect(rowFor(v2, S1)).toMatchObject({ score: "6.50", version: 2 });
      expect(rowFor(v2, S2)).toMatchObject({ assessmentId: null, score: null });
      // A screen with an old version and different content is stale.
      expect(await save(tx, "teacher", id, [form(v1, S1, { score: "9" })])).toEqual({ ok: false, error: { code: "conflict.stale" } });
      const counts = (await audits(tx, id)).filter((a) => a.action === "class_assessment.results_saved").at(-1)!.data;
      expect(counts).toMatchObject({ addedCount: 0, changedCount: 1, removedCount: 1 });
    });
  });

  it("a student who is not on the sheet is a stale roster", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const other = A.records.students.find((s) => !STUDENTS.includes(s.id))!;
      const r = await save(tx, "teacher", id, [{ studentId: other.id, assessmentId: null, version: null, score: "5", level: "", comment: "" }]);
      expect(r).toEqual({ ok: false, error: { code: "conflict.stale" } });
    });
  });

  it("a teacher cannot change a result the owner entered (403); the owner and branch manager can", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const o = (await view(tx, "owner", id))!;
      expect((await save(tx, "owner", id, [form(o, S1, { score: "5" })])).ok).toBe(true);
      const t = (await view(tx, "teacher", id))!;
      expect(rowFor(t, S1).canWrite).toBe(false);
      expect(await refused(save(tx, "teacher", id, [form(t, S1, { score: "9" })]))).toBe(true);
      const bm = (await view(tx, "branch_manager", id))!;
      expect(await save(tx, "branch_manager", id, [form(bm, S1, { score: "9" })])).toMatchObject({ ok: true, data: { changed: 1 } });
      // The teacher may still add a result for a student without one.
      const t2 = (await view(tx, "teacher", id))!;
      expect(await save(tx, "teacher", id, [form(t2, S2, { score: "4" })])).toMatchObject({ ok: true, data: { added: 1 } });
    });
  });

  it("a teacher of the class enters scores on a sheet the owner made (the sheet itself stays the owner's)", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx, "owner");
      const v0 = (await view(tx, "teacher", id))!;
      expect(v0.sheet.canChange).toBe(false);
      expect(v0.canSave).toBe(true);
      expect(await save(tx, "teacher", id, [form(v0, S1, { score: "7", comment: "Khá (mẫu)" })])).toMatchObject({ ok: true, data: { added: 1 } });
    });
  });

  it("sales, the accountant and HR cannot save", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v0 = (await view(tx, "teacher", id))!;
      for (const role of ["sales", "accountant", "hr"] as const) {
        expect(await refused(save(tx, role, id, [form(v0, S1, { score: "5" })])), role).toBe(true);
      }
    });
  });
});

describe("change and delete a sheet", () => {
  it("changing the scale moves every result; a top score below a stored score is refused", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v0 = (await view(tx, "teacher", id))!;
      await save(tx, "teacher", id, [form(v0, S1, { score: "8" })]);
      const t = ctxOf("teacher");
      const shrink = await run(tx, t, () => updateSheet({ tx }, t, { id, version: v0.sheet.version, kind: "mid_course", assessedOn: DAY, maxScore: "7,5", scale: "Thang điểm 10 (mẫu)" }));
      expect(shrink).toMatchObject({ ok: false, error: { code: "assessments.max_below_scores", fields: { maxScore: "assessments.max_below_scores" } } });
      const ok = await run(tx, t, () => updateSheet({ tx }, t, { id, version: v0.sheet.version, kind: "end_of_course", assessedOn: DAY, maxScore: "100", scale: "Thang điểm 100 (mẫu)" }));
      expect(ok.ok).toBe(true);
      const v1 = (await view(tx, "teacher", id))!;
      expect(v1.sheet).toMatchObject({ kind: "end_of_course", maxScore: "100.00", scale: "Thang điểm 100 (mẫu)", version: 2 });
      expect(await rows(tx, sql`select kind, max_score::text as max, scale from assessment where class_assessment_id = ${id}`)).toEqual([{ kind: "end_of_course", max: "100.00", scale: "Thang điểm 100 (mẫu)" }]);
      const updated = (await audits(tx, id)).find((a) => a.action === "class_assessment.updated")!;
      expect(updated.data).toMatchObject({ fields: ["kind", "maxScore", "scale"], maxScore: "100.00" });
      // A stale form is refused, an unchanged one writes nothing.
      expect(await run(tx, t, () => updateSheet({ tx }, t, { id, version: 1, kind: "end_of_course", assessedOn: DAY, maxScore: "100", scale: "Thang điểm 100 (mẫu)" }))).toEqual({ ok: false, error: { code: "conflict.stale" } });
    });
  });

  it("a teacher cannot change or delete a sheet the owner made (403); the branch manager can", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx, "owner");
      const t = ctxOf("teacher");
      const v = (await view(tx, "teacher", id))!;
      expect(v.sheet.canChange).toBe(false);
      expect(await refused(run(tx, t, () => updateSheet({ tx }, t, { id, version: v.sheet.version, kind: "mid_course", assessedOn: DAY, maxScore: "20", scale: "x" })))).toBe(true);
      expect(await refused(run(tx, t, () => deleteSheet({ tx }, t, { id })))).toBe(true);
      const bm = ctxOf("branch_manager");
      expect((await run(tx, bm, () => updateSheet({ tx }, bm, { id, version: v.sheet.version, kind: "mid_course", assessedOn: DAY, maxScore: "20", scale: "x" }))).ok).toBe(true);
    });
  });

  it("deletes an empty sheet (audited) but not one with results", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v0 = (await view(tx, "teacher", id))!;
      await save(tx, "teacher", id, [form(v0, S1, { score: "8" })]);
      const t = ctxOf("teacher");
      expect(await run(tx, t, () => deleteSheet({ tx }, t, { id }))).toEqual({ ok: false, error: { code: "assessments.has_results" } });
      const v1 = (await view(tx, "teacher", id))!;
      await save(tx, "teacher", id, [form(v1, S1, {})]);
      expect(await run(tx, t, () => deleteSheet({ tx }, t, { id }))).toEqual({ ok: true, data: { classId: MINE.id } });
      expect(await view(tx, "teacher", id)).toBeNull();
      expect((await audits(tx, id)).map((a) => a.action)).toEqual(["class_assessment.created", "class_assessment.results_saved", "class_assessment.results_saved", "class_assessment.deleted"]);
    });
  });
});

describe("who reads sheets (AC3, AC4)", () => {
  it("student-records roles of the branch read; HR is refused; another teacher and another branch get not found", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx);
      const v0 = (await view(tx, "teacher", id))!;
      await save(tx, "teacher", id, [form(v0, S1, { score: "8" })]);
      for (const role of ["owner", "branch_manager", "accountant"] as const) {
        const v = await view(tx, role, id);
        expect(v?.rows.length, role).toBeGreaterThan(0);
        expect(v?.canSave, role).toBe(role !== "accountant");
      }
      // Sales work at branch 2 only: the sheet of a branch-1 class is not found.
      expect(await view(tx, "sales", id)).toBeNull();
      const hr = ctxOf("hr");
      expect(await refused(run(tx, hr, () => getSheet(tx, hr, id)))).toBe(true);
      // The list for the class.
      const t = ctxOf("teacher");
      const list = await run(tx, t, () => listSheets(tx, t, MINE.id));
      expect(list.map((s) => s.id)).toContain(id);
      expect(list.find((s) => s.id === id)?.resultCount).toBe(1);
    });
  });

  it("another teacher's sheet is not found", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx, "owner", OTHERS.id, { assessedOn: sc.classEnrolments.find((ce) => ce.classId === OTHERS.id)!.joinedOn });
      expect(await view(tx, "teacher", id)).toBeNull();
      const t = ctxOf("teacher");
      expect(await run(tx, t, () => saveResults({ tx }, t, { sheetId: id, rows: [] }))).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await run(tx, t, () => deleteSheet({ tx }, t, { id }))).toEqual({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("the student profile list (AC3)", () => {
  it("lists a student's results newest first for the student-records roles; HR and other branches get none", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx, "owner");
      const o = (await view(tx, "owner", id))!;
      await save(tx, "owner", id, [form(o, S1, { score: "7,5", level: "B1", comment: "Khá (mẫu)" })]);
      const owner = ctxOf("owner");
      const list = await run(tx, owner, () => listStudentAssessments(tx, owner, S1));
      // The seed also holds a later result of this student (a sheet of 2026-11-20): newest first.
      expect(list.map((r) => r.assessedOn)).toEqual([...list.map((r) => r.assessedOn)].sort().reverse());
      expect(list.find((r) => r.comment === "Khá (mẫu)")).toMatchObject({ kind: "mid_course", assessedOn: DAY, classCode: MINE.code, score: "7.50", maxScore: "10.00", scale: "Thang điểm 10 (mẫu)", level: "B1", comment: "Khá (mẫu)" });
      for (const role of ["branch_manager", "accountant"] as const) {
        const c = ctxOf(role);
        expect((await run(tx, c, () => listStudentAssessments(tx, c, S1))).length, role).toBe(list.length);
      }
      const sales = ctxOf("sales");
      expect(await run(tx, sales, () => listStudentAssessments(tx, sales, S1))).toEqual([]);
      const hr = ctxOf("hr");
      expect(await refused(run(tx, hr, () => listStudentAssessments(tx, hr, S1)))).toBe(true);
    });
  });

  it("a teacher gets class results of classes they teach, never placement results or other classes' (roles.md)", async () => {
    await rolledBack(async (tx) => {
      const id = await make(tx, "owner");
      const o = (await view(tx, "owner", id))!;
      await save(tx, "owner", id, [form(o, S1, { score: "7" })]);
      const t = ctxOf("teacher");
      const list = await run(tx, t, () => listStudentAssessments(tx, t, S1));
      expect(list.length).toBeGreaterThan(0);
      expect(list.every((r) => r.kind !== "placement" && r.classCode !== null)).toBe(true);
      expect(list.some((r) => r.classCode === MINE.code)).toBe(true);
    });
  });
});

describe("a substitute-only teacher (teaches a session of the class, is not its class teacher)", () => {
  const SUB_CLASS = OTHERS;
  const JOINED = sc.classEnrolments.find((ce) => ce.classId === SUB_CLASS.id)!;
  /** Makes the teacher the substitute of one session of a class taught by someone else. */
  const substitute = async (tx: Tx) => {
    await setRequestContext(tx, ctxOf("owner"));
    const s = sc.sessions.find((x) => x.classId === SUB_CLASS.id)!;
    await tx.execute(sql`update class_session set substitute_teacher_id = ${TEACHER_PROFILE.id} where id = ${s.id}`);
  };

  it("reads and adds sheets, enters scores on their own sheet, but cannot change the owner's sheet", async () => {
    await rolledBack(async (tx) => {
      expect(SUB_CLASS.teacherId).not.toBe(TEACHER_PROFILE.id);
      const day = JOINED.joinedOn;
      const ownerSheet = await make(tx, "owner", SUB_CLASS.id, { assessedOn: day });
      const t = ctxOf("teacher");
      // Not a teacher of the class yet: 404.
      expect(await view(tx, "teacher", ownerSheet)).toBeNull();
      await substitute(tx);
      // Read.
      const seen = await view(tx, "teacher", ownerSheet);
      expect(seen?.sheet.id).toBe(ownerSheet);
      expect(seen?.sheet.canChange).toBe(false);
      // Add (and enter scores on) their own sheet.
      const mine = await make(tx, "teacher", SUB_CLASS.id, { assessedOn: day });
      const v = (await view(tx, "teacher", mine))!;
      expect(v.sheet.canChange).toBe(true);
      const r = await save(tx, "teacher", mine, [form(v, JOINED.studentId, { score: "6" })]);
      expect(r).toMatchObject({ ok: true, data: { added: 1 } });
      // Change own sheet: allowed.
      const up = await run(tx, t, () => updateSheet({ tx }, t, { id: mine, version: v.sheet.version, kind: "mid_course", assessedOn: day, maxScore: "20", scale: "Thang điểm 20 (mẫu)" }));
      expect(up.ok).toBe(true);
      // Change the owner's sheet: refused (403).
      const ov = (await view(tx, "teacher", ownerSheet))!;
      expect(await refused(run(tx, t, () => updateSheet({ tx }, t, { id: ownerSheet, version: ov.sheet.version, kind: "mid_course", assessedOn: day, maxScore: "20", scale: "Thang điểm 20 (mẫu)" })))).toBe(true);
    });
  });
});
