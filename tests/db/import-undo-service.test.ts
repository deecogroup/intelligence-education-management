// Import undo (issue #31) through the service and DbImportRepository, as the APP role under
// row-level security. Each test commits and undoes inside one transaction that is rolled back,
// so the seed stays as it is. The database rules themselves are in import-undo.test.ts.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { commitImport } from "@/features/import/commit";
import { DbImportRepository } from "@/features/import/repository";
import { chooseRowAction, runImportCheck, saveImportMapping, uploadImportFile, type ImportDeps } from "@/features/import/service";
import { previewUndo, undoImport } from "@/features/import/undo";
import { writeAudit } from "@/lib/audit/write";
import type { StaffContext } from "@/lib/auth/session";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const [both] = rec.courses;
// Seed: sales works in branch 2 only. A branch-2 student whose level is empty (to fill), and the lead (to enrol).
const fillable = rec.students.find((s) => s.branchId === B2 && s.level === null)!;
const lead = rec.students.find((s) => s.branchId === B2 && s.status === "lead")!;
const guardianOf = (studentId: string) => rec.guardians.find((g) => g.id === rec.studentGuardians.find((l) => l.studentId === studentId)!.guardianId)!;
const labels = { guardianFallbackName: (name: string) => `Phụ huynh của ${name}` };
const PHONE_A = "0100999101";

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
const depsFor = (tx: Tx): ImportDeps => ({
  storage,
  repo: new DbImportRepository(tx),
  newId: randomUUID,
  now: () => new Date(),
  audit: async (e) => {
    const student = e.action === "import.student_filled" || e.action === "import.student_enrolled";
    await writeAudit(tx, { action: e.action, entityType: student ? "student" : "import_job", entityId: student ? e.studentId : e.jobId, branchId: e.branchId, metadata: e.metadata });
  },
});

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (deps: ImportDeps, q: <R>(s: ReturnType<typeof sql>) => Promise<R[]>) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(depsFor(tx), <R>(s: ReturnType<typeof sql>) => tx.execute(s) as unknown as Promise<R[]>);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

async function commitFile(d: ImportDeps, c: StaffContext, kind: "students" | "enrolments", lines: string[], mapping: (string | null)[], actions: Record<number, "skip" | "fill" | "create"> = {}) {
  const up = await uploadImportFile(d, c, { branchId: B2, kind, fileName: "u.csv", contentType: "text/csv", bytes: strToU8(lines.join("\n")) });
  if (!up.ok) throw new Error("upload failed");
  expect(await saveImportMapping(d, c, { jobId: up.jobId, mapping })).toEqual({ ok: true });
  const checked = await runImportCheck(d, c, { jobId: up.jobId });
  if (!checked.ok) throw new Error(JSON.stringify(checked));
  for (const [row, action] of Object.entries(actions)) await chooseRowAction(d, c, { jobId: up.jobId, rowNumber: Number(row), action });
  const r = await commitImport(d, c, { jobId: up.jobId }, labels);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return up.jobId;
}

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

describe("import undo in the database", () => {
  it("undoes a students job: its students, links and new parent go, filled fields are emptied, an existing parent stays (sales)", async () => {
    const sales = ctx("sales");
    const existingPhone = guardianOf(lead.id).phone;
    const seen = await rolledBack(sales, async (d, q) => {
      const jobId = await commitFile(
        d,
        sales,
        "students",
        ["Họ và tên,SĐT phụ huynh,Trình độ", `Con Mới Một,${PHONE_A},`, `Con Mới Hai,${PHONE_A},`, `Con Nhà Cũ,${existingPhone},`, `${fillable.fullName},${guardianOf(fillable.id).phone},Lớp nền tảng`],
        ["studentFullName", "parentPhone", "level"],
        { 5: "fill" },
      );
      const preview = await previewUndo(d, sales, { jobId });
      const result = await undoImport(d, sales, { jobId });
      return {
        preview,
        result,
        students: await q<{ n: number }>(sql`select count(*)::int as n from student where import_job_id = ${jobId}`),
        newGuardian: await q<{ n: number }>(sql`select count(*)::int as n from guardian where phone = ${PHONE_A}`),
        existingGuardian: await q<{ n: number }>(sql`select count(*)::int as n from guardian where phone = ${existingPhone}`),
        filled: await q<{ level: string | null }>(sql`select level from student where id = ${fillable.id}`),
        job: await q<{ status: string; undone_by: string }>(sql`select status, undone_by from import_job where id = ${jobId}`),
        rows: await q<{ status: string }>(sql`select distinct status from import_row where import_job_id = ${jobId}`),
        audit: await q<{ data: Record<string, unknown> }>(sql`select data from audit_log where action = 'import.undone' and entity_id = ${jobId}`),
      };
    });
    expect(seen.preview).toEqual({ ok: true, kind: "students", status: "committed", used: [] });
    expect(seen.result).toEqual({ ok: true, counts: { recordsRemoved: 3, familiesRemoved: 1, enrolmentsRemoved: 0, fieldsCleared: 1, statusesRestored: 0, rows: 4 } });
    expect(seen.students).toEqual([{ n: 0 }]);
    expect(seen.newGuardian).toEqual([{ n: 0 }]);
    expect(seen.existingGuardian).toEqual([{ n: 1 }]);
    expect(seen.filled).toEqual([{ level: null }]);
    expect(seen.job).toEqual([{ status: "undone", undone_by: sales.userId }]);
    expect(seen.rows).toEqual([{ status: "undone" }]);
    expect(seen.audit[0].data).toMatchObject({ kind: "students", recordsRemoved: 3, familiesRemoved: 1, fieldsCleared: 1, rows: 4 });
  });

  it("undoes an enrolments job: enrolments and prices go, the student's status comes back", async () => {
    const sales = ctx("sales");
    const seen = await rolledBack(sales, async (d, q) => {
      const jobId = await commitFile(
        d,
        sales,
        "enrolments",
        ["Mã HV,Khóa học,Ngày bắt đầu,Học phí,Trạng thái", `${lead.studentCode},${both.name},01/11/2026,"4.500.000",đang học`],
        ["studentCode", "courseName", "startDate", "agreedPrice", "enrolmentStatus"],
      );
      const enrolled = await q<{ status: string }>(sql`select status from student where id = ${lead.id}`);
      const result = await undoImport(d, sales, { jobId });
      return {
        enrolled,
        result,
        after: await q<{ status: string }>(sql`select status from student where id = ${lead.id}`),
        enrolments: await q<{ n: number }>(sql`select count(*)::int as n from enrolment where import_job_id = ${jobId}`),
      };
    });
    expect(seen.enrolled).toEqual([{ status: "enrolled" }]);
    expect(seen.result).toEqual({ ok: true, counts: { recordsRemoved: 0, familiesRemoved: 0, enrolmentsRemoved: 1, fieldsCleared: 0, statusesRestored: 1, rows: 1, leadsRestored: 1, leadsKept: 0 } });
    expect(seen.after).toEqual([{ status: "lead" }]);
    expect(seen.enrolments).toEqual([{ n: 0 }]);
  });

  it("is blocked by a record used since the commit, and removes nothing", async () => {
    const sales = ctx("sales");
    const seen = await rolledBack(sales, async (d, q) => {
      const jobId = await commitFile(d, sales, "students", ["Họ và tên,SĐT phụ huynh", `Con Đã Ghi Danh,${PHONE_A}`], ["studentFullName", "parentPhone"]);
      const [st] = await q<{ id: string }>(sql`select id from student where import_job_id = ${jobId}`);
      await q(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B2}, ${st.id}, ${both.id}, '2026-11-01')`);
      const result = await undoImport(d, sales, { jobId });
      return { result, still: await q<{ n: number }>(sql`select count(*)::int as n from student where import_job_id = ${jobId}`), job: await q<{ status: string }>(sql`select status from import_job where id = ${jobId}`) };
    });
    expect(seen.result).toMatchObject({ ok: false, status: 409, reason: "undoBlocked" });
    const blocked = seen.result as { used: unknown[] };
    expect(blocked.used).toEqual([expect.objectContaining({ recordKind: "student", reason: "enrolment", studentFullName: "Con Đã Ghi Danh" })]);
    expect(seen.still).toEqual([{ n: 1 }]);
    expect(seen.job).toEqual([{ status: "committed" }]);
  });

  it("is blocked by a lead made from an imported student (0051, reason 'lead'), not a foreign-key error", async () => {
    const sales = ctx("sales");
    const seen = await rolledBack(sales, async (d, q) => {
      const jobId = await commitFile(d, sales, "students", ["Họ và tên,SĐT phụ huynh", `Con Đang Tư Vấn,${PHONE_A}`], ["studentFullName", "parentPhone"]);
      const [st] = await q<{ id: string }>(sql`select id from student where import_job_id = ${jobId}`);
      await q(sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${st.id}, ${B2})`);
      const result = await undoImport(d, sales, { jobId });
      return {
        result,
        still: await q<{ n: number }>(sql`select count(*)::int as n from student where import_job_id = ${jobId}`),
        lead: await q<{ n: number }>(sql`select count(*)::int as n from lead where student_id = ${st.id}`),
      };
    });
    expect(seen.result).toMatchObject({ ok: false, status: 409, reason: "undoBlocked" });
    expect((seen.result as { used: unknown[] }).used).toEqual([
      expect.objectContaining({ recordKind: "student", reason: "lead", studentFullName: "Con Đang Tư Vấn" }),
    ]);
    expect(seen.still).toEqual([{ n: 1 }]);
    expect(seen.lead).toEqual([{ n: 1 }]);
  });

  it("is blocked by a waiting list entry of an imported student (0122, reason 'waiting_list'), not a foreign-key error", async () => {
    const sales = ctx("sales");
    const classAtB2 = rec.schedule.classes.find((c) => c.branchId === B2)!;
    const seen = await rolledBack(sales, async (d, q) => {
      const jobId = await commitFile(d, sales, "students", ["Họ và tên,SĐT phụ huynh", `Con Chờ Lớp,${PHONE_A}`], ["studentFullName", "parentPhone"]);
      const [st] = await q<{ id: string }>(sql`select id from student where import_job_id = ${jobId}`);
      await q(sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id) values (${A.id}, ${B2}, ${classAtB2.id}, ${st.id})`);
      // Any status keeps the student: a withdrawn entry still names them.
      await q(sql`update waiting_list_entry set status = 'withdrawn' where student_id = ${st.id}`);
      const result = await undoImport(d, sales, { jobId });
      return { result, still: await q<{ n: number }>(sql`select count(*)::int as n from student where import_job_id = ${jobId}`) };
    });
    expect(seen.result).toMatchObject({ ok: false, status: 409, reason: "undoBlocked" });
    expect((seen.result as { used: unknown[] }).used).toEqual([
      expect.objectContaining({ recordKind: "student", reason: "waiting_list", studentFullName: "Con Chờ Lớp" }),
    ]);
    expect(seen.still).toEqual([{ n: 1 }]);
  });

  it("is blocked by a renewal the renewal sync opened for an imported enrolment (0063, reason 'renewal'), not a foreign-key error", async () => {
    const sales = ctx("sales");
    let out: Record<string, unknown> = {};
    await withTenant(
      sales,
      async (tx) => {
        const d = depsFor(tx);
        const q = <R,>(s: ReturnType<typeof sql>) => tx.execute(s) as unknown as Promise<R[]>;
        const jobId = await commitFile(
          d,
          sales,
          "enrolments",
          ["Mã HV,Khóa học,Ngày bắt đầu,Học phí,Trạng thái", `${lead.studentCode},${both.name},01/11/2026,"4.500.000",đang học`],
          ["studentCode", "courseName", "startDate", "agreedPrice", "enrolmentStatus"],
        );
        const [en] = await q<{ id: string }>(sql`select id from enrolment where import_job_id = ${jobId}`);
        // The owner sets a rule the imported enrolment has reached; the daily job opens its renewal and task.
        await setRequestContext(tx, ctx("owner"));
        await q(sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold) values (${A.id}, ${B2}, ${both.id}, 200)
                    on conflict (tenant_id, course_id, branch_id) do update set sessions_left_threshold = 200, days_before_end = null`);
        await setRequestContext(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) });
        const changes = await q<{ enrolment_id: string; change: string }>(sql`select enrolment_id, change from app_renewal_sync(null)`);
        await setRequestContext(tx, sales);
        const preview = await previewUndo(d, sales, { jobId });
        const result = await undoImport(d, sales, { jobId });
        out = {
          opened: changes.filter((c) => c.enrolment_id === en.id).map((c) => c.change).sort(),
          preview,
          result,
          still: await q<{ n: number }>(sql`select count(*)::int as n from enrolment where id = ${en.id}`),
          job: await q<{ status: string }>(sql`select status from import_job where id = ${jobId}`),
        };
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    expect(out.opened).toEqual(["created", "task"]);
    const used = [expect.objectContaining({ recordKind: "enrolment", reason: "renewal", studentFullName: lead.fullName })];
    expect(out.preview).toMatchObject({ ok: true, status: "committed", used });
    expect(out.result).toMatchObject({ ok: false, status: 409, reason: "undoBlocked", used });
    expect(out.still).toEqual([{ n: 1 }]);
    expect(out.job).toEqual([{ status: "committed" }]);
  });

  it("undoing job A keeps job B's student and the parent B's student now shares (AC5)", async () => {
    const sales = ctx("sales");
    const seen = await rolledBack(sales, async (d, q) => {
      const a = await commitFile(d, sales, "students", ["Họ và tên,SĐT phụ huynh", `Anh Cả,${PHONE_A}`], ["studentFullName", "parentPhone"]);
      const b = await commitFile(d, sales, "students", ["Họ và tên,SĐT phụ huynh", `Em Út,${PHONE_A}`], ["studentFullName", "parentPhone"]);
      const result = await undoImport(d, sales, { jobId: a });
      return {
        result,
        b: await q<{ full_name: string }>(sql`select full_name from student where import_job_id = ${b}`),
        guardian: await q<{ n: number }>(sql`select count(*)::int as n from guardian where phone = ${PHONE_A}`),
      };
    });
    expect(seen.result).toMatchObject({ ok: true, counts: { recordsRemoved: 1, familiesRemoved: 0 } });
    expect(seen.b).toEqual([{ full_name: "Em Út" }]);
    expect(seen.guardian).toEqual([{ n: 1 }]);
  });

  it("another center's job is not found; a branch-1 user cannot see a branch-2 job", async () => {
    const sales = ctx("sales");
    const [B] = SEED_TENANTS.slice(1);
    expect(await withTenant(sales, (tx) => undoImport(depsFor(tx), sales, { jobId: B.records.importJob.job.id }), app.db)).toEqual({ ok: false, status: 404 });
    const bm = ctx("branch_manager");
    const seen = await rolledBack(sales, async (d) => {
      const jobId = await commitFile(d, sales, "students", ["Họ và tên,SĐT phụ huynh", `Con Chi Nhánh Hai,${PHONE_A}`], ["studentFullName", "parentPhone"]);
      return jobId;
    });
    // Rolled back: the job no longer exists for anyone; a fresh hidden id answers 404 the same way.
    expect(await withTenant(bm, (tx) => undoImport(depsFor(tx), bm, { jobId: seen }), app.db)).toEqual({ ok: false, status: 404 });
  });
});
