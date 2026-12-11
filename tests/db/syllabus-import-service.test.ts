// Syllabus import (issue #91) through the service and DbImportRepository, as the APP role under
// row-level security: the check and its summary, commit in append and replace mode, the mode
// rules (required when the course has lessons, replace refused while a lesson is taught), who
// may run it (AC5), the undo that restores replaced lessons, and an undo blocked by a later
// edit. A course is created for this file in beforeAll (owner); jobs that an undo needs are
// committed for real, everything else is rolled back, and afterAll removes what was written.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole, SyllabusImportMode } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { commitImport } from "@/features/import/commit";
import { DbImportRepository } from "@/features/import/repository";
import { chooseRowAction, listImportRows, runImportCheck, saveImportMapping, uploadImportFile, type ImportDeps } from "@/features/import/service";
import { previewUndo, undoImport } from "@/features/import/undo";
import { writeAudit } from "@/lib/audit/write";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
/** Seeded: offered only at branch 1, with a class whose first sessions are taught. */
const TAUGHT_COURSE = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1 && c.billingUnit === "sessions")!;
/** Offered at both branches: only the owner edits its syllabus (row 30). */
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;
const labels = { guardianFallbackName: (name: string) => name };

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
// Audit entries are written only in rolled-back transactions: a committed entry with a newer
// action would make the older migrations' rollback tests fail (the audit log is append-only).
const depsFor = (tx: Tx, audit = true): ImportDeps => ({
  storage,
  repo: new DbImportRepository(tx),
  newId: randomUUID,
  now: () => new Date(),
  audit: async (e) => {
    if (!audit) return;
    if (e.action === "import.student_filled" || e.action === "import.student_enrolled") throw new Error("unexpected student audit");
    await writeAudit(tx, { action: e.action, entityType: "import_job", entityId: e.jobId, branchId: e.branchId, metadata: e.metadata });
  },
});
const run = <T>(c: StaffContext, fn: (deps: ImportDeps, tx: Tx) => Promise<T>) => withTenant(c, (tx) => fn(depsFor(tx, false), tx), app.db);

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (deps: ImportDeps, tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(depsFor(tx), tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const lessonsOf = (tx: Tx, courseId: string) =>
  rows<{ id: string; sequence_no: number; title: string; vocabulary: string | null; materials: unknown }>(
    tx,
    sql`select id, sequence_no, title, vocabulary, materials from syllabus_lesson where course_id = ${courseId} order by sequence_no`,
  );

// Three lessons, numbered; one material link that is not http(s) (a warning, not saved).
const csv = () =>
  strToU8(
    [
      "Bài,Tên bài,Từ vựng,Tài liệu",
      "1,Chào hỏi (mẫu),hello; hi,Sách mẫu https://example.com/sach",
      "2,Gia đình (mẫu),mother; father,ftp://example.com/x",
      "3,Trường học (mẫu),,",
    ].join("\n"),
  );
const MAPPING = ["lessonNumber", "lessonTitle", "lessonVocabulary", "lessonMaterials"];

async function checkedJob(c: StaffContext, courseId: string, branchId = B1, bytes = csv()) {
  const up = await run(c, (d) =>
    uploadImportFile(d, c, { branchId, kind: "syllabus", courseId, fileName: "giao-trinh.csv", contentType: "text/csv", bytes }),
  );
  if (!up.ok) throw new Error(`upload failed: ${JSON.stringify(up)}`);
  jobs.push(up.jobId);
  expect(await run(c, (d) => saveImportMapping(d, c, { jobId: up.jobId, mapping: MAPPING }))).toEqual({ ok: true });
  const r = await run(c, (d) => runImportCheck(d, c, { jobId: up.jobId }));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}

const commit = (d: ImportDeps, c: StaffContext, jobId: string, syllabusMode?: SyllabusImportMode) =>
  commitImport(d, c, { jobId, syllabusMode }, labels);

/** The course created for this file (branch 1 only, no class) with two lessons. */
let C = "";
/** Every job this file created, removed in afterAll with the saved mapping (0025's rollback test needs neither). */
const jobs: string[] = [];

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  await withTenant(
    ctx("owner"),
    async (tx) => {
      const [c] = await rows<{ id: string }>(
        tx,
        sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
            values (${A.id}, 'Khoá dịch vụ nhập giáo trình (dữ liệu mẫu)', 'sessions', 12, 90) returning id`,
      );
      C = c.id;
      await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${C}, ${B1})`);
      const [s] = await rows<{ id: string }>(tx, sql`insert into syllabus (tenant_id, course_id) values (${A.id}, ${C}) returning id`);
      await tx.execute(sql`insert into syllabus_lesson (tenant_id, syllabus_id, course_id, sequence_no, title, vocabulary)
          values (${A.id}, ${s.id}, ${C}, 1, 'Bài cũ 1 (mẫu)', 'cũ'), (${A.id}, ${s.id}, ${C}, 2, 'Bài cũ 2 (mẫu)', null)`);
    },
    app.db,
  );
});

afterAll(async () => {
  if (C || jobs.length) {
    await withTenant(
      ctx("owner"),
      async (tx) => {
        await tx.execute(sql`delete from import_job where course_id = ${C}`);
        for (const id of jobs) await tx.execute(sql`delete from import_job where id = ${id}`);
        // The mapping saved for this file's headers, too.
        await tx.execute(sql`delete from import_mapping where tenant_id = ${A.id} and kind = 'syllabus'`);
        await tx.execute(sql`delete from syllabus where course_id = ${C}`);
        await tx.execute(sql`delete from course_branch where course_id = ${C}`);
        await tx.execute(sql`delete from course where id = ${C}`);
      },
      app.db,
    );
  }
  await app?.close();
});

describe("syllabus import in the database (#91)", () => {
  it("checks the rows and previews the change (AC2, AC3)", async () => {
    const bm = ctx("branch_manager");
    const { jobId, summary } = await checkedJob(bm, C);
    expect(summary.syllabus).toEqual({ lessonsToCreate: 3, existingLessons: 2, taughtLessons: 0 });
    expect(summary.blocking).toBe(0);
    const listed = await run(bm, (d) => listImportRows(d, bm, { jobId, afterRow: 0, limit: 50, problemsOnly: false }));
    if (!listed.ok) throw new Error("rows");
    expect(listed.items.map((r) => [r.lessonNumber, r.lessonTitle, r.result])).toEqual([
      ["1", "Chào hỏi (mẫu)", "ready"],
      ["2", "Gia đình (mẫu)", "warning"],
      ["3", "Trường học (mẫu)", "ready"],
    ]);
    expect(listed.items[1].problems).toEqual([expect.objectContaining({ code: "linkIgnored", field: "lessonMaterials" })]);
  });

  it("asks for a mode when the course has lessons, then appends after them", async () => {
    const bm = ctx("branch_manager");
    const { jobId } = await checkedJob(bm, C);
    await rolledBack(bm, async (d, tx) => {
      expect(await commit(d, bm, jobId)).toEqual({ ok: false, status: 422, reason: "modeRequired" });
      const r = await commit(d, bm, jobId, "append");
      expect(r).toMatchObject({ ok: true, counts: { created: 3, lessonsCreated: 3, lessonsRemoved: 0, syllabusMode: "append" } });
      const lessons = await lessonsOf(tx, C);
      expect(lessons.map((l) => [l.sequence_no, l.title])).toEqual([
        [1, "Bài cũ 1 (mẫu)"],
        [2, "Bài cũ 2 (mẫu)"],
        [3, "Chào hỏi (mẫu)"],
        [4, "Gia đình (mẫu)"],
        [5, "Trường học (mẫu)"],
      ]);
      // Only the http(s) link is kept.
      expect(lessons[2].materials).toEqual([{ label: "Sách mẫu", url: "https://example.com/sach" }]);
      expect(lessons[3].materials).toEqual([]);
      const [audit] = await rows<{ action: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, data from audit_log where entity_id = ${jobId} and action = 'import.committed'`,
      );
      expect(audit.data).toMatchObject({ kind: "syllabus", lessonsCreated: 3, lessonsRemoved: 0, syllabusMode: "append" });
      const linked = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from import_row where import_job_id = ${jobId} and syllabus_lesson_id is not null`,
      );
      expect(linked[0].n).toBe(3);
    });
  });

  it("replaces the course's lessons when none is taught", async () => {
    const owner = ctx("owner");
    const { jobId } = await checkedJob(owner, C);
    await rolledBack(owner, async (d, tx) => {
      const r = await commit(d, owner, jobId, "replace");
      expect(r).toMatchObject({ ok: true, counts: { lessonsCreated: 3, lessonsRemoved: 2, syllabusMode: "replace" } });
      expect((await lessonsOf(tx, C)).map((l) => [l.sequence_no, l.title])).toEqual([
        [1, "Chào hỏi (mẫu)"],
        [2, "Gia đình (mẫu)"],
        [3, "Trường học (mẫu)"],
      ]);
    });
  });

  it("refuses to replace a syllabus with taught lessons; append still works", async () => {
    const bm = ctx("branch_manager");
    const { jobId, summary } = await checkedJob(bm, TAUGHT_COURSE.id);
    expect(summary.syllabus?.taughtLessons).toBeGreaterThan(0);
    await rolledBack(bm, async (d) => {
      expect(await commit(d, bm, jobId, "replace")).toEqual({ ok: false, status: 409, reason: "lessonsTaught" });
    });
    await rolledBack(bm, async (d, tx) => {
      const before = (await lessonsOf(tx, TAUGHT_COURSE.id)).length;
      expect(await commit(d, bm, jobId, "append")).toMatchObject({ ok: true, counts: { lessonsCreated: 3 } });
      expect((await lessonsOf(tx, TAUGHT_COURSE.id)).length).toBe(before + 3);
    });
  });

  it("only who may edit the course's syllabus can import it (AC5)", async () => {
    const sales = ctx("sales");
    await expect(
      run(sales, (d) =>
        uploadImportFile(d, sales, { branchId: B2, kind: "syllabus", courseId: SHARED.id, fileName: "g.csv", contentType: "text/csv", bytes: csv() }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    const bm = ctx("branch_manager");
    // A course offered at a branch that is not theirs: owner only.
    await expect(
      run(bm, (d) =>
        uploadImportFile(d, bm, { branchId: B1, kind: "syllabus", courseId: SHARED.id, fileName: "g.csv", contentType: "text/csv", bytes: csv() }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(
      await run(bm, (d) =>
        uploadImportFile(d, bm, { branchId: B1, kind: "syllabus", courseId: randomUUID(), fileName: "g.csv", contentType: "text/csv", bytes: csv() }),
      ),
    ).toEqual({ ok: false, status: 404 });
    // The owner may import the shared course.
    const owner = ctx("owner");
    const { summary } = await checkedJob(owner, SHARED.id);
    expect(summary.syllabus?.lessonsToCreate).toBe(3);
  });

  it("undo removes the imported lessons and brings back the replaced ones", async () => {
    const bm = ctx("branch_manager");
    const { jobId } = await checkedJob(bm, C);
    const committed = await run(bm, (d) => commit(d, bm, jobId, "replace"));
    expect(committed).toMatchObject({ ok: true, counts: { lessonsRemoved: 2 } });

    // A later edit of an imported lesson blocks the undo (checked, then rolled back).
    await rolledBack(ctx("owner"), async (d, tx) => {
      await tx.execute(sql`update syllabus_lesson set vocabulary = 'sửa sau khi nhập' where course_id = ${C} and sequence_no = 1`);
      const p = await previewUndo(d, ctx("owner"), { jobId });
      expect(p).toMatchObject({ ok: true, status: "committed" });
      if (!p.ok) return;
      expect(p.used).toEqual(expect.arrayContaining([expect.objectContaining({ recordKind: "syllabus_lesson", reason: "edited" })]));
      expect(await undoImport(d, ctx("owner"), { jobId })).toMatchObject({ ok: false, status: 409, reason: "undoBlocked" });
    });

    // Sales (branch 2) cannot see the branch-1 job at all.
    expect(await run(ctx("sales"), (d) => undoImport(d, ctx("sales"), { jobId }))).toEqual({ ok: false, status: 404 });

    // Undone in a rolled-back transaction, so its audit entry can be checked and leaves nothing.
    await rolledBack(bm, async (d, tx) => {
      const undone = await undoImport(d, bm, { jobId });
      expect(undone).toMatchObject({ ok: true, counts: { lessonsRemoved: 3, lessonsRestored: 2 } });
      expect((await lessonsOf(tx, C)).map((l) => [l.sequence_no, l.title, l.vocabulary])).toEqual([
        [1, "Bài cũ 1 (mẫu)", "cũ"],
        [2, "Bài cũ 2 (mẫu)", null],
      ]);
      const [audit] = await rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where entity_id = ${jobId} and action = 'import.undone'`,
      );
      expect(audit.data).toMatchObject({ kind: "syllabus", lessonsRemoved: 3, lessonsRestored: 2 });
    });
    // Undone for real (no audit entry, see depsFor) so later cases start from the two old lessons.
    expect(await run(bm, (d) => undoImport(d, bm, { jobId }))).toMatchObject({ ok: true, counts: { lessonsRestored: 2 } });
  });

  it("a same-branch user who may not edit the course gets 403 at every step (AC5)", async () => {
    // The owner's job for the shared course at branch 2 (sales) and at branch 1 (branch manager).
    const owner = ctx("owner");
    for (const [role, branchId] of [["sales", B2], ["branch_manager", B1]] as const) {
      const { jobId } = await checkedJob(owner, SHARED.id, branchId);
      const c = ctx(role);
      await expect(run(c, (d) => saveImportMapping(d, c, { jobId, mapping: MAPPING }))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(run(c, (d) => runImportCheck(d, c, { jobId }))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(run(c, (d) => chooseRowAction(d, c, { jobId, rowNumber: 2, action: "skip" }))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(run(c, (d) => commit(d, c, jobId, "append"))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(run(c, (d) => undoImport(d, c, { jobId }))).rejects.toBeInstanceOf(ForbiddenError);
      await expect(run(c, (d) => previewUndo(d, c, { jobId }))).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("a refused commit leaves the job checked and the lessons as they were", async () => {
    const bm = ctx("branch_manager");
    const { jobId } = await checkedJob(bm, C);
    // Committed transactions: a returned refusal must have written nothing.
    expect(await run(bm, (d) => commit(d, bm, jobId))).toEqual({ ok: false, status: 422, reason: "modeRequired" });
    await run(bm, async (_d, tx) => {
      const [job] = await rows<{ status: string; syllabus_mode: string | null }>(tx, sql`select status, syllabus_mode from import_job where id = ${jobId}`);
      expect(job).toEqual({ status: "validated", syllabus_mode: null });
      expect((await lessonsOf(tx, C)).map((l) => l.title)).toEqual(["Bài cũ 1 (mẫu)", "Bài cũ 2 (mẫu)"]);
    });
  });

  it("refuses an append past the editor's 300 lessons; replace still fits", async () => {
    const lines = ["Tên bài", ...Array.from({ length: 299 }, (_, i) => `Bài ${i + 1} (mẫu)`)];
    const owner = ctx("owner");
    const up = await run(owner, (d) =>
      uploadImportFile(d, owner, { branchId: B1, kind: "syllabus", courseId: C, fileName: "dai.csv", contentType: "text/csv", bytes: strToU8(lines.join("\n")) }),
    );
    if (!up.ok) throw new Error("upload");
    jobs.push(up.jobId);
    expect(await run(owner, (d) => saveImportMapping(d, owner, { jobId: up.jobId, mapping: ["lessonTitle"] }))).toEqual({ ok: true });
    const r = await run(owner, (d) => runImportCheck(d, owner, { jobId: up.jobId }));
    expect(r).toMatchObject({ ok: true, summary: { syllabus: { lessonsToCreate: 299, existingLessons: 2 } } });
    expect(await run(owner, (d) => commit(d, owner, up.jobId, "append"))).toEqual({ ok: false, status: 422, reason: "tooManyLessons" });
    await rolledBack(owner, async (d) => {
      expect(await commit(d, owner, up.jobId, "replace")).toMatchObject({ ok: true, counts: { lessonsCreated: 299, lessonsRemoved: 2 } });
    });
  });
});
