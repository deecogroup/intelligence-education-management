// Import commit (issue #28) through the service and DbImportRepository, as the APP role under
// row-level security: students, parents and sibling links in one transaction, fill of empty
// fields, the undo trail, audit entries, and a second import of the same file. Each commit runs
// in a transaction that is rolled back, so the seed stays as it is (jobs that were only
// checked remain, as in import-check.test.ts).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { commitImport, getImportResult, markImportFailed } from "@/features/import/commit";
import { DbImportRepository } from "@/features/import/repository";
import { chooseRowAction, runImportCheck, saveImportMapping, uploadImportFile, type ImportDeps } from "@/features/import/service";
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
// Seed: sales works in branch 2 only.
const inB1 = rec.students.find((s) => s.branchId === B1)!;
// A branch-2 student whose level is empty, so the import can fill it.
const inB2 = rec.students.find((s) => s.branchId === B2 && s.level === null)!;
const labels = { guardianFallbackName: (name: string) => `Phụ huynh của ${name}` };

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
    const student = e.action === "import.student_filled";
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
/** Runs fn in one transaction (audit entries written) and rolls it back. */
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

// Invented rows around seed (fake) students, for a branch-2 job:
// 2: a branch-2 student again, with a level (fill); 3 and 4: two new siblings with a
// new 0100 phone; 5: a new child of a branch-1 family (existing guardian, invisible to sales);
// 6: a student who left.
const PHONE_NEW = "0100999001";
const PHONE_LEFT = "0100999002";
const csv = () =>
  strToU8(
    [
      "Họ và tên,SĐT phụ huynh,Phụ huynh,Trình độ,Trạng thái",
      `${inB2.fullName},${guardianOf(inB2.id).phone},,Lớp nền tảng,`,
      `Anh Em Một,${PHONE_NEW},Phụ Huynh Mới,,đang học`,
      `Anh Em Hai,${PHONE_NEW},,,`,
      `Con Út Gia Đình Khác,${guardianOf(inB1.id).phone},,,`,
      `Đã Nghỉ Học,${PHONE_LEFT},,,đã nghỉ`,
    ].join("\n"),
  );
const MAPPING = ["studentFullName", "parentPhone", "parentFullName", "level", "studentStatus"];

async function checkedJob(c: StaffContext, deps?: ImportDeps) {
  const go = <T>(fn: (d: ImportDeps) => Promise<T>) => (deps ? fn(deps) : run(c, fn));
  const up = await go((d) => uploadImportFile(d, c, { branchId: B2, fileName: "a.csv", contentType: "text/csv", bytes: csv() }));
  if (!up.ok) throw new Error("upload failed");
  await go((d) => saveImportMapping(d, c, { jobId: up.jobId, mapping: MAPPING }));
  const r = await go((d) => runImportCheck(d, c, { jobId: up.jobId }));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return up.jobId;
}

describe("import commit in the database", () => {
  it("uses parent phones the seed does not have", () => {
    expect(rec.guardians.map((g) => g.phone)).not.toContain(PHONE_NEW);
    expect(rec.guardians.map((g) => g.phone)).not.toContain(PHONE_LEFT);
  });

  it("saves students, parents and sibling links in one transaction (sales, branch 2)", async () => {
    const sales = ctx("sales");
    const jobId = await checkedJob(sales);
    await run(sales, (d) => chooseRowAction(d, sales, { jobId, rowNumber: 2, action: "fill" }));

    const seen = await rolledBack(sales, async (d, tx) => {
      const r = await commitImport(d, sales, { jobId }, labels);
      const q = <T>(s: ReturnType<typeof sql>) => tx.execute(s) as unknown as Promise<T[]>;
      return {
        r,
        job: (await q<{ status: string; committed_by: string }>(sql`select status, committed_by from import_job where id = ${jobId}`))[0],
        students: await q<{ full_name: string; status: string; leaving_reason: string | null; branch_id: string; student_code: string }>(
          sql`select full_name, status, leaving_reason, branch_id, student_code from student where import_job_id = ${jobId} order by full_name`,
        ),
        links: await q<{ full_name: string; guardian_phone: string; relationship: string; is_primary: boolean }>(
          sql`select s.full_name, g.phone as guardian_phone, sg.relationship, sg.is_primary
                from student_guardian sg join student s on s.id = sg.student_id join guardian g on g.id = sg.guardian_id
               where s.import_job_id = ${jobId} order by s.full_name`,
        ),
        newGuardians: await q<{ full_name: string; phone: string }>(sql`select full_name, phone from guardian where phone in (${PHONE_NEW}, ${PHONE_LEFT}) order by phone`),
        filled: (await q<{ level: string | null; version: number }>(sql`select level, version from student where id = ${inB2.id}`))[0],
        rows: await q<{ row_number: number; status: string; undo_data: unknown }>(
          sql`select row_number, status, undo_data from import_row where import_job_id = ${jobId} order by row_number`,
        ),
        audits: await q<{ action: string; entity_type: string; metadata: Record<string, unknown> }>(
          sql`select action, entity_type, data as metadata from audit_log where action in ('import.committed', 'import.student_filled') and (entity_id = ${jobId} or data->>'importJobId' = ${jobId}::text) order by action`,
        ),
        consent: await q<{ n: number }>(sql`select count(*)::int as n from consent_record c join student s on s.id = c.student_id where s.import_job_id = ${jobId}`),
        portal: await q<{ n: number }>(sql`select count(*)::int as n from portal_account p join student s on s.id = p.student_id where s.import_job_id = ${jobId}`),
        result: await getImportResult(d, sales, { jobId, afterRow: 0, limit: 50 }),
      };
    });

    expect(seen.r).toEqual({ ok: true, counts: { created: 4, filled: 1, skipped: 0, familiesCreated: 2, familiesReused: 1 } });
    expect(seen.job).toEqual({ status: "committed", committed_by: sales.userId });
    expect(seen.students.map((s) => [s.full_name, s.status, s.leaving_reason, s.branch_id])).toEqual([
      ["Anh Em Hai", "lead", null, B2],
      ["Anh Em Một", "lead", null, B2], // "đang học" stays a lead until an enrolment exists (defaults row 44)
      ["Con Út Gia Đình Khác", "lead", null, B2],
      ["Đã Nghỉ Học", "left", "other", B2],
    ]);
    for (const s of seen.students) expect(s.student_code).toMatch(/^HV\d{6,}$/);
    expect(seen.links).toEqual([
      { full_name: "Anh Em Hai", guardian_phone: PHONE_NEW, relationship: "other", is_primary: true },
      { full_name: "Anh Em Một", guardian_phone: PHONE_NEW, relationship: "other", is_primary: true },
      // The branch-1 family's parent, invisible to sales before, is now linked and visible.
      { full_name: "Con Út Gia Đình Khác", guardian_phone: guardianOf(inB1.id).phone, relationship: "other", is_primary: true },
      { full_name: "Đã Nghỉ Học", guardian_phone: PHONE_LEFT, relationship: "other", is_primary: true },
    ]);
    expect(seen.newGuardians).toEqual([
      { full_name: "Phụ Huynh Mới", phone: PHONE_NEW },
      { full_name: "Phụ huynh của Đã Nghỉ Học", phone: PHONE_LEFT },
    ]);
    expect(seen.filled.level).toBe("Lớp nền tảng");
    expect(seen.rows.map((r) => r.status)).toEqual(["imported", "imported", "imported", "imported", "imported"]);
    expect(seen.audits).toMatchObject([
      {
        action: "import.committed",
        entity_type: "import_job",
        metadata: { created: 4, filled: 1, skipped: 0, familiesCreated: 2, familiesReused: 1, lookups: 4 },
      },
      { action: "import.student_filled", entity_type: "student", metadata: { importJobId: jobId, fields: ["level"] } },
    ]);
    expect(seen.consent).toEqual([{ n: 0 }]);
    expect(seen.portal).toEqual([{ n: 0 }]);
    if (!seen.result.ok) throw new Error("result failed");
    expect(seen.result.items.map((i) => i.outcome)).toEqual(["filled", "created", "created", "created", "created"]);

    // Rolled back: nothing was saved and the job is still checked.
    const after = await withTenant(sales, (tx) => tx.execute(sql`select status from import_job where id = ${jobId}`), app.db);
    expect(after).toEqual([{ status: "validated" }]);
  });

  it("keeps a file code equal to the next generated code, and generates the one after it", async () => {
    const sales = ctx("sales");
    const seen = await rolledBack(sales, async (d, tx) => {
      const [{ codes }] = (await tx.execute(sql`select app_next_student_codes(1) as codes`)) as unknown as { codes: string[] }[];
      // Taking a code inside this transaction moves the counter; the file then uses that code.
      const next = codes[0].replace(/\d+$/, (n) => String(Number(n) + 1).padStart(n.length, "0"));
      const file = ["Mã HV,Họ và tên,SĐT phụ huynh", `,Không Có Mã,0100999011`, `${next},Có Mã,0100999012`].join("\n");
      const up = await uploadImportFile(d, sales, { branchId: B2, fileName: "b.csv", contentType: "text/csv", bytes: strToU8(file) });
      if (!up.ok) throw new Error("upload failed");
      await saveImportMapping(d, sales, { jobId: up.jobId, mapping: ["studentCode", "studentFullName", "parentPhone"] });
      await runImportCheck(d, sales, { jobId: up.jobId });
      const r = await commitImport(d, sales, { jobId: up.jobId }, labels);
      const rows = (await tx.execute(
        sql`select full_name, student_code from student where import_job_id = ${up.jobId} order by full_name`,
      )) as unknown as { full_name: string; student_code: string }[];
      return { r, rows, next };
    });
    expect(seen.r).toMatchObject({ ok: true });
    expect(seen.rows.find((x) => x.full_name === "Có Mã")?.student_code).toBe(seen.next);
    expect(seen.rows.find((x) => x.full_name === "Không Có Mã")?.student_code).not.toBe(seen.next);
  });

  it("marks every row of a second import of the same file as a likely duplicate", async () => {
    const sales = ctx("sales");
    const seen = await rolledBack(sales, async (d) => {
      const first = await checkedJob(sales, d);
      expect(await commitImport(d, sales, { jobId: first }, labels)).toMatchObject({ ok: true });
      const second = await checkedJob(sales, d);
      const r = await runImportCheck(d, sales, { jobId: second });
      return r.ok ? r.summary : null;
    });
    // Row 2 already matched before; every row is now a likely duplicate of a saved student.
    expect(seen).toMatchObject({ total: 5, duplicate: 5, studentsToCreate: 0, skipped: 5 });
  });

  it("refuses with checkChanged when another commit saved the same students first", async () => {
    const sales = ctx("sales");
    const outcome = await rolledBack(sales, async (d) => {
      const a = await checkedJob(sales, d);
      const b = await checkedJob(sales, d);
      expect(await commitImport(d, sales, { jobId: a }, labels)).toMatchObject({ ok: true });
      return commitImport(d, sales, { jobId: b }, labels);
    });
    expect(outcome).toEqual({ ok: false, status: 409, reason: "checkChanged" });
  });

  it("lets the branch manager of another branch neither see nor commit the job, and marks a failed job", async () => {
    const sales = ctx("sales");
    const jobId = await checkedJob(sales);
    const manager = ctx("branch_manager"); // branch 1 only
    expect(await run(manager, (d) => commitImport(d, manager, { jobId }, labels))).toEqual({ ok: false, status: 404 });
    await run(sales, (d) => markImportFailed(d, sales, { jobId }));
    const after = await withTenant(sales, (tx) => tx.execute(sql`select status from import_job where id = ${jobId}`), app.db);
    expect(after).toEqual([{ status: "failed" }]);
  });
});
