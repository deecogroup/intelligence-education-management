// Enrolment import (issue #30) through the service and DbImportRepository, as the APP role under
// row-level security: matching seed students of the job's branch, enrolments with and without a
// price, students set to enrolled, the undo trail and audit. Each commit is rolled back, so the
// seed stays as it is (checked jobs remain, as in import-commit-service.test.ts).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { commitImport, getImportResult } from "@/features/import/commit";
import { DbImportRepository } from "@/features/import/repository";
import { chooseRowAction, listImportRows, runImportCheck, saveImportMapping, uploadImportFile, type ImportDeps } from "@/features/import/service";
import { writeAudit } from "@/lib/audit/write";
import type { StaffContext } from "@/lib/auth/session";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const guardianOf = (studentId: string) => {
  const link = rec.studentGuardians.find((l) => l.studentId === studentId)!;
  return rec.guardians.find((g) => g.id === link.guardianId)!;
};
// Seed: sales works in branch 2 only. Courses: [0] at both branches, [1] branch 1 only, [2] branch 2 (by months).
const [both, b1Only, monthly] = rec.courses;
const lead = rec.students.find((s) => s.branchId === B2 && s.status === "lead")!;
const left = rec.students.find((s) => s.branchId === B2 && s.status === "left")!;
const inB1 = rec.students.find((s) => s.branchId === B1)!;
const labels = { guardianFallbackName: (name: string) => name };

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
const depsFor = (tx: Tx, audit: boolean): ImportDeps => ({
  storage,
  repo: new DbImportRepository(tx),
  newId: randomUUID,
  now: () => new Date(),
  audit: async (e) => {
    if (!audit) return;
    const student = e.action === "import.student_filled" || e.action === "import.student_enrolled";
    await writeAudit(tx, {
      action: e.action,
      entityType: student ? "student" : "import_job",
      entityId: student ? e.studentId : e.jobId,
      branchId: e.branchId,
      metadata: e.metadata,
    });
  },
});
const run = <T>(c: StaffContext, fn: (deps: ImportDeps) => Promise<T>) => withTenant(c, (tx) => fn(depsFor(tx, false)), app.db);

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (deps: ImportDeps, tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(depsFor(tx, true), tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

// 2: the branch-2 lead by code, priced, current; 3: the branch-2 student who left, by name and
// parent phone, monthly course, no price; 4: a branch-1 student (not found for a branch-2 job);
// 5: a course not offered at branch 2; 6: a course name that does not exist.
const csv = () =>
  strToU8(
    [
      "Mã HV,Họ và tên,SĐT phụ huynh,Khóa học,Ngày bắt đầu,Học phí,Trạng thái",
      `${lead.studentCode},,,${both.name.toUpperCase()},01/11/2026,"4.500.000",đang học`,
      `,${left.fullName},${guardianOf(left.id).phone},${monthly.name},01/11/2026,,đang học`,
      `${inB1.studentCode},,,${both.name},01/11/2026,1000000,`,
      `${lead.studentCode},,,${b1Only.name},01/11/2026,1000000,`,
      `${lead.studentCode},,,Khóa Không Tồn Tại,01/11/2026,1000000,`,
    ].join("\n"),
  );
const MAPPING = ["studentCode", "studentFullName", "parentPhone", "courseName", "startDate", "agreedPrice", "enrolmentStatus"];

async function checkedJob(c: StaffContext) {
  const up = await run(c, (d) => uploadImportFile(d, c, { branchId: B2, kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: csv() }));
  if (!up.ok) throw new Error("upload failed");
  expect(await run(c, (d) => saveImportMapping(d, c, { jobId: up.jobId, mapping: MAPPING }))).toEqual({ ok: true });
  const r = await run(c, (d) => runImportCheck(d, c, { jobId: up.jobId }));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}

describe("enrolment import in the database", () => {
  it("matches seed students and courses of the job's branch (branch 2)", async () => {
    // The owner imports here: the seed student who left has overdue tuition, which blocks sales (see the overdue tests below).
    const owner = ctx("owner");
    const { jobId, summary } = await checkedJob(owner);
    expect(summary.enrolments).toEqual({
      toCreate: 2,
      current: 2,
      finished: 0,
      pricesUnknown: 1,
      studentsToEnrol: 2,
      unknownCourses: [{ name: "Khóa Không Tồn Tại", rows: 1 }],
    });
    const rows = await run(owner, (d) => listImportRows(d, owner, { jobId, afterRow: 0, limit: 50, problemsOnly: false }));
    if (!rows.ok) throw new Error("rows");
    expect(rows.items.map((r) => [r.rowNumber, r.result, r.problems.map((p) => p.code)])).toEqual([
      [2, "ready", []],
      [3, "warning", ["priceMissing"]],
      [4, "error", ["studentNotFound"]],
      [5, "error", ["courseNotOffered"]],
      [6, "error", ["courseNotFound"]],
    ]);
    // The job keeps its kind, and the mapping is saved for enrolment files only.
    const [job] = (await withTenant(owner, (tx) => tx.execute(sql`select kind from import_job where id = ${jobId}`), app.db)) as unknown as { kind: string }[];
    expect(job.kind).toBe("enrolments");
  });

  it("commits enrolments, a price only where the file has one, and enrols the students", async () => {
    // The owner imports here: the seed student who left has overdue tuition, which blocks sales (see the overdue tests below).
    const owner = ctx("owner");
    const { jobId } = await checkedJob(owner);
    for (const rowNumber of [4, 5, 6]) await run(owner, (d) => chooseRowAction(d, owner, { jobId, rowNumber, action: "skip" }));

    const seen = await rolledBack(owner, async (d, tx) => {
      const r = await commitImport(d, owner, { jobId }, labels);
      const q = <T>(s: ReturnType<typeof sql>) => tx.execute(s) as unknown as Promise<T[]>;
      return {
        r,
        enrolments: await q<{ student_id: string; course_id: string; status: string; source: string; sessions_purchased: number | null; start_date: string; price: string | null; revision: number | null; list_price: string | null }>(
          sql`select e.student_id, e.course_id, e.status, e.source, e.sessions_purchased, e.start_date::text,
                     p.agreed_price_vnd::text as price, p.revision::int, p.list_price_vnd::text as list_price
                from enrolment e left join enrolment_price p on p.enrolment_id = e.id
               where e.import_job_id = ${jobId} order by e.student_id = ${lead.id} desc`,
        ),
        students: await q<{ id: string; status: string; leaving_reason: string | null }>(
          sql`select id, status, leaving_reason from student where id in (${lead.id}, ${left.id}) order by id = ${lead.id} desc`,
        ),
        rows: await q<{ row_number: number; status: string; enrolment_id: string | null; undo_data: Record<string, unknown> | null }>(
          sql`select row_number, status, enrolment_id, undo_data from import_row where import_job_id = ${jobId} order by row_number`,
        ),
        audits: await q<{ action: string; entity_id: string; metadata: Record<string, unknown> }>(
          sql`select action, entity_id, data as metadata from audit_log
               where action in ('import.committed', 'import.student_enrolled') and (entity_id = ${jobId} or data->>'importJobId' = ${jobId}::text)
               order by action, entity_id = ${lead.id} desc`,
        ),
        result: await getImportResult(d, owner, { jobId, afterRow: 0, limit: 50 }),
      };
    });

    expect(seen.r).toEqual({
      ok: true,
      counts: { created: 2, filled: 0, skipped: 3, familiesCreated: 0, familiesReused: 0, enrolmentsCreated: 2, enrolledCount: 2, leadsEnrolled: 1, pricesUnknown: 1 },
    });
    expect(seen.enrolments).toEqual([
      { student_id: lead.id, course_id: both.id, status: "active", source: "import", sessions_purchased: both.sessionCount, start_date: "2026-11-01", price: "4500000", revision: 1, list_price: String(both.feeVnd) },
      // No price in the file: no price row (unknown), never 0. Months course: no sessions.
      { student_id: left.id, course_id: monthly.id, status: "active", source: "import", sessions_purchased: null, start_date: "2026-11-01", price: null, revision: null, list_price: null },
    ]);
    expect(seen.students).toEqual([
      { id: lead.id, status: "enrolled", leaving_reason: null },
      { id: left.id, status: "enrolled", leaving_reason: null },
    ]);
    expect(seen.rows.map((r) => [r.row_number, r.status, r.enrolment_id !== null])).toEqual([
      [2, "imported", true],
      [3, "imported", true],
      [4, "skipped", false],
      [5, "skipped", false],
      [6, "skipped", false],
    ]);
    expect(seen.rows[1].undo_data).toEqual({
      createdEnrolment: true,
      previousStudentStatus: { status: "left", leavingReason: left.leavingReason, leavingNote: null },
    });
    expect(seen.audits).toMatchObject([
      { action: "import.committed", metadata: { kind: "enrolments", created: 2, enrolmentsCreated: 2, enrolledCount: 2, enquiriesEnrolled: 1, pricesUnknown: 1, skipped: 3 } },
      { action: "import.student_enrolled", entity_id: lead.id, metadata: { importJobId: jobId, previousStatus: "lead" } },
      { action: "import.student_enrolled", entity_id: left.id, metadata: { importJobId: jobId, previousStatus: "left" } },
    ]);
    if (!seen.result.ok) throw new Error("result");
    expect(seen.result.items.map((i) => [i.rowNumber, i.outcome, i.studentCode])).toEqual([
      [2, "created", lead.studentCode],
      [3, "created", left.studentCode],
      [4, "skipped", null],
      [5, "skipped", null],
      [6, "skipped", null],
    ]);
  });

  it("sees the price-less enrolment as a duplicate on a second import of the same file", async () => {
    // The owner imports here: the seed student who left has overdue tuition, which blocks sales (see the overdue tests below).
    const owner = ctx("owner");
    const first = await checkedJob(owner);
    for (const rowNumber of [4, 5, 6]) await run(owner, (d) => chooseRowAction(d, owner, { jobId: first.jobId, rowNumber, action: "skip" }));
    const codes = await rolledBack(owner, async (d) => {
      expect((await commitImport(d, owner, { jobId: first.jobId }, labels)).ok).toBe(true);
      const second = await uploadImportFile(d, owner, { branchId: B2, kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: csv() });
      if (!second.ok) throw new Error("upload");
      // The mapping saved for this branch and kind is offered again.
      expect(second).toMatchObject({ mappingSource: "saved", mapping: MAPPING });
      await saveImportMapping(d, owner, { jobId: second.jobId, mapping: MAPPING });
      await runImportCheck(d, owner, { jobId: second.jobId });
      const rows = await listImportRows(d, owner, { jobId: second.jobId, afterRow: 0, limit: 2, problemsOnly: false });
      if (!rows.ok) throw new Error("rows");
      return rows.items.map((r) => [r.action, r.problems.map((p) => p.code)]);
    });
    expect(codes).toEqual([
      ["skip", ["existingEnrolment"]],
      ["skip", ["priceMissing", "existingEnrolment"]],
    ]);
  });

  // #120: sales skip the overdue student's row and the rest of the file is imported.
  it("lets sales skip the row of a student with overdue tuition and commit the other rows", async () => {
    const sales = ctx("sales");
    const { jobId } = await checkedJob(sales);
    // Row 3 (overdue) cannot be committed by sales; the rows that cannot be matched are skipped too.
    for (const rowNumber of [3, 4, 5, 6]) {
      expect(await run(sales, (d) => chooseRowAction(d, sales, { jobId, rowNumber, action: "skip" }))).toMatchObject({ ok: true });
    }
    const seen = await rolledBack(sales, async (d, tx) => {
      const r = await commitImport(d, sales, { jobId }, labels);
      const enrolled = (await tx.execute(sql`select student_id from enrolment where import_job_id = ${jobId}`)) as unknown as { student_id: string }[];
      return { r, students: enrolled.map((e) => e.student_id) };
    });
    expect(seen.r).toMatchObject({ ok: true, counts: { enrolmentsCreated: 1, skipped: 4 } });
    expect(seen.students).toEqual([lead.id]);
  });

  it("surfaces a malformed payments.overdue_blocks_enrolment as SQLSTATE 22023 from the commit (the route maps it to import.overdue_setting_invalid)", async () => {
    const owner = ctx("owner");
    const { jobId } = await checkedJob(owner);
    for (const rowNumber of [4, 5, 6]) await run(owner, (d) => chooseRowAction(d, owner, { jobId, rowNumber, action: "skip" }));
    const err = await rolledBack(owner, async (d, tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', '"yes"'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      // The failed statement aborts the transaction: a savepoint keeps the rollback clean.
      await tx.execute(sql`savepoint s`);
      const e = await commitImport(d, owner, { jobId }, labels).catch((x: unknown) => x);
      await tx.execute(sql`rollback to savepoint s`);
      return e;
    });
    const cause = (err as { cause?: { code?: string; message?: string } }).cause ?? (err as { code?: string; message?: string });
    expect(cause.code).toBe("22023");
    expect(cause.message).toContain("payments.overdue_blocks_enrolment");
  });

  // #120: the seed student who left (branch 2) has overdue tuition. The check flags their row for
  // sales, so sales see it before the commit; the owner is not flagged; with the setting off nobody is.
  it("flags a row of a student with overdue tuition for sales, not for the owner, and not with the setting off", async () => {
    const problemsOfRow3 = async (c: StaffContext, settingOff = false) =>
      rolledBack(c, async (d, tx) => {
        if (settingOff) {
          await setRequestContext(tx, ctx("owner"));
          await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)
                               on conflict (tenant_id, key) do update set value = excluded.value`);
          await setRequestContext(tx, c);
        }
        const up = await uploadImportFile(d, c, { branchId: B2, kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: csv() });
        if (!up.ok) throw new Error("upload");
        await saveImportMapping(d, c, { jobId: up.jobId, mapping: MAPPING });
        await runImportCheck(d, c, { jobId: up.jobId });
        const rows = await listImportRows(d, c, { jobId: up.jobId, afterRow: 0, limit: 50, problemsOnly: false });
        if (!rows.ok) throw new Error("rows");
        return rows.items.find((r) => r.rowNumber === 3)!;
      });
    const sales = await problemsOfRow3(ctx("sales"));
    expect(sales).toMatchObject({ result: "error", action: null });
    expect(sales.problems).toContainEqual(expect.objectContaining({ code: "studentOverdue", level: "error", studentCode: left.studentCode }));
    expect((await problemsOfRow3(ctx("owner"))).problems.map((p) => p.code)).toEqual(["priceMissing"]);
    expect((await problemsOfRow3(ctx("sales"), true)).problems.map((p) => p.code)).toEqual(["priceMissing"]);
  });
});
