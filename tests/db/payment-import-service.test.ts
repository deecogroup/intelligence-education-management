// Payment history import (issue #87) through the service and DbImportRepository, as the APP role
// under row-level security: matching a seed enrolment of the job's branch (plain branch-scoped
// reads, so the accountant works), the check's warnings and errors, the commit (no receipt, no
// counter, no commission accrual, counts-only audit), the undo, and who may do what (AC6).
// Each commit is rolled back, so the seed stays as it is. The checked jobs and the saved mapping
// this file creates are removed in afterAll (the 0048 rollback tests refuse while any payments job
// or mapping exists, and CI runs every file on one fresh database).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { commitImport } from "@/features/import/commit";
import { DbImportRepository } from "@/features/import/repository";
import {
  chooseRowAction,
  errorFileRows,
  listImportRows,
  runImportCheck,
  saveImportMapping,
  uploadImportFile,
  type ImportDeps,
} from "@/features/import/service";
import { importHistory, previewUndo, undoImport } from "@/features/import/undo";
import { writeAudit } from "@/lib/audit/write";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const labels = { guardianFallbackName: (name: string) => name };

// An unpaid enrolment entered by hand at branch 2, whose student has no other enrolment of the course there.
const E = rec.enrolments.find(
  (e) =>
    e.branchId === B2 &&
    e.source === "manual" &&
    !rec.payments.some((p) => p.enrolmentId === e.id) &&
    rec.enrolments.filter((x) => x.studentId === e.studentId && x.courseId === e.courseId && x.branchId === B2).length === 1,
)!;
const student = rec.students.find((s) => s.id === E.studentId)!;
const courseName = rec.courses.find((c) => c.id === E.courseId)!.name;
const inB1 = rec.students.find((s) => s.branchId === B1)!;

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
const depsFor = (tx: Tx, audit: boolean, sink?: unknown[]): ImportDeps => ({
  storage,
  repo: new DbImportRepository(tx),
  newId: randomUUID,
  now: () => new Date(),
  audit: async (e) => {
    sink?.push(e);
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
const rows = async <T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (deps: ImportDeps, tx: Tx, audits: unknown[]) => Promise<T>): Promise<T> {
  let out: T | undefined;
  const audits: unknown[] = [];
  await withTenant(
    c,
    async (tx) => {
      out = await fn(depsFor(tx, true, audits), tx, audits);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

// Jobs uploaded by this file, and the payments mappings that existed before it ran.
const createdJobs: string[] = [];
let mappingsBefore: string[] = [];
const paymentMappings = (tx: Tx) =>
  rows<{ id: string }>(tx, sql`select tenant_id::text || ':' || branch_id::text || ':' || header_signature as id from import_mapping where kind = 'payments'`);

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  expect(E).toBeTruthy();
  mappingsBefore = (await withTenant(ctx("owner"), paymentMappings, app.db)).map((m) => m.id);
});
afterAll(async () => {
  if (app) {
    // As the center owner (import_job_keep_history lets only the owner remove kept history).
    await withTenant(
      ctx("owner"),
      async (tx) => {
        if (createdJobs.length > 0) {
          await tx.execute(sql`delete from import_job where id in (${sql.join(createdJobs.map((id) => sql`${id}::uuid`), sql`, `)})`);
        }
        for (const m of await paymentMappings(tx)) {
          if (mappingsBefore.includes(m.id)) continue;
          await tx.execute(sql`delete from import_mapping where kind = 'payments'
            and tenant_id::text || ':' || branch_id::text || ':' || header_signature = ${m.id}`);
        }
      },
      app.db,
    );
  }
  await app?.close();
});

// 2: by code, a method the file does not know, a receipt number; 3: by code, the same day and
// amount again (duplicate); 4: a student of branch 1 (not found for a branch-2 job); 5: no such
// course; 6: amount 0; 7: "1tr5".
const csv = () =>
  strToU8(
    [
      "Mã HV,Khóa học,Ngày thanh toán,Số tiền,Hình thức,Số phiếu thu,Ghi chú",
      `${student.studentCode},${courseName.toUpperCase()},05/10/2026,"1.500.000",ví Momo,PT-2023/0042,Đợt 1`,
      `${student.studentCode},${courseName},05/10/2026,1500000,TM,,`,
      `${inB1.studentCode},${courseName},05/10/2026,1000000,TM,,`,
      `${student.studentCode},Khóa Không Tồn Tại,05/10/2026,1000000,TM,,`,
      `${student.studentCode},${courseName},06/10/2026,0,TM,,`,
      `${student.studentCode},${courseName},07/10/2026,1tr5,TM,,`,
    ].join("\n"),
  );
const MAPPING = ["studentCode", "courseName", "paidOn", "amountVnd", "method", "receiptNumber", "note"];

async function checkedJob(c: StaffContext) {
  const up = await run(c, (d) => uploadImportFile(d, c, { branchId: B2, kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: csv() }));
  if (!up.ok) throw new Error("upload failed");
  createdJobs.push(up.jobId);
  expect(await run(c, (d) => saveImportMapping(d, c, { jobId: up.jobId, mapping: MAPPING }))).toEqual({ ok: true });
  const r = await run(c, (d) => runImportCheck(d, c, { jobId: up.jobId }));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}
const SKIP = [3, 4, 5, 6, 7];

describe("payment import in the database", () => {
  it("lets the accountant check a file against branch-scoped records (AC2, AC3, AC6)", async () => {
    const accountant = ctx("accountant");
    const { jobId, summary } = await checkedJob(accountant);
    expect(summary).toMatchObject({ total: 6, ready: 0, warning: 2, error: 4, blocking: 4, skipped: 1, duplicate: 1 });
    expect(summary.payments).toMatchObject({ toCreate: 1, totalVnd: 1_500_000, enrolments: 1, unknownMethod: 1 });
    const list = await run(accountant, (d) => listImportRows(d, accountant, { jobId, afterRow: 0, limit: 50, problemsOnly: false }));
    if (!list.ok) throw new Error("rows");
    expect(list.items.map((r) => [r.rowNumber, r.result, r.problems.map((p) => p.code)])).toEqual([
      [2, "warning", ["unknownMethod"]],
      [3, "warning", ["likelyDuplicatePayment"]],
      [4, "error", ["studentNotFound"]],
      [5, "error", ["enrolmentNotFound"]],
      [6, "error", ["zeroAmount"]],
      [7, "error", ["invalidAmount"]],
    ]);
    expect(list.items[0]).toMatchObject({ studentCode: student.studentCode, courseName: courseName.toUpperCase(), paidOn: "2026-10-05", amountVnd: 1_500_000 });
    const file = await run(accountant, (d) => errorFileRows(d, accountant, { jobId }));
    expect(file.ok && file.rows.length).toBe(6);
    // The job is a payments job; the saved mapping belongs to this kind.
    const [kind] = await rows<{ kind: string }>(await asTx(accountant), sql`select kind from import_job where id = ${jobId}`);
    expect(kind.kind).toBe("payments");
  });

  it("commits payments with no receipt, counter or accrual, a counts-only audit, then undoes them (AC4, AC5)", async () => {
    const accountant = ctx("accountant");
    const { jobId } = await checkedJob(accountant);
    for (const rowNumber of SKIP) await run(accountant, (d) => chooseRowAction(d, accountant, { jobId, rowNumber, action: "skip" }));
    const seen = await rolledBack(accountant, async (d, tx, audits) => {
      const counterBefore = await rows(tx, sql`select year, next_number from receipt_counter where branch_id = ${B2} order by year`);
      const result = await commitImport(d, accountant, { jobId }, labels);
      const pays = await rows<{ amount: number; method: string; external_receipt_number: string | null; note: string | null; import_job_id: string; paid_at: string }>(
        tx,
        sql`select amount_vnd::int as amount, method, external_receipt_number, note, import_job_id,
               to_char(paid_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS') as paid_at from payment where import_job_id = ${jobId}`,
      );
      const receipts = await rows(tx, sql`select 1 from receipt r join payment p on p.id = r.payment_id where p.import_job_id = ${jobId}`);
      const accruals = await rows(tx, sql`select 1 from commission_accrual_job a join payment p on p.id = a.payment_id where p.import_job_id = ${jobId}`);
      const counterAfter = await rows(tx, sql`select year, next_number from receipt_counter where branch_id = ${B2} order by year`);
      const rowStates = await rows<{ row_number: number; status: string; has_payment: boolean }>(
        tx,
        sql`select row_number, status, payment_id is not null as has_payment from import_row where import_job_id = ${jobId} order by row_number`,
      );
      const auditRows = await rows<{ action: string; metadata: unknown }>(tx, sql`select action, data as metadata from audit_log where entity_id = ${jobId}`);
      const preview = await previewUndo(d, accountant, { jobId });
      const undone = await undoImport(d, accountant, { jobId });
      const after = await rows(tx, sql`select 1 from payment where import_job_id = ${jobId}`);
      const rowsAfterUndo = await rows<{ status: string }>(tx, sql`select status from import_row where import_job_id = ${jobId} and row_number = 2`);
      return { result, pays, receipts, accruals, counterBefore, counterAfter, rowStates, auditRows, preview, undone, after, rowsAfterUndo, audits };
    });
    expect(seen.result).toEqual({ ok: true, counts: { created: 1, filled: 0, skipped: 5, familiesCreated: 0, familiesReused: 0, paymentsCreated: 1 } });
    expect(seen.pays).toEqual([
      { amount: 1_500_000, method: "other", external_receipt_number: "PT-2023/0042", note: "Đợt 1", import_job_id: jobId, paid_at: expect.stringContaining("2026-10-04 17:00:00") },
    ]);
    expect(seen.receipts).toEqual([]);
    expect(seen.accruals).toEqual([]);
    expect(seen.counterAfter).toEqual(seen.counterBefore);
    expect(seen.rowStates.map((r) => [r.row_number, r.status, r.has_payment])).toEqual([
      [2, "imported", true],
      [3, "skipped", false],
      [4, "skipped", false],
      [5, "skipped", false],
      [6, "skipped", false],
      [7, "skipped", false],
    ]);
    // Counts only: no amount in the entries every staff role can read.
    expect(seen.auditRows.map((a) => a.action)).toContain("import.committed");
    for (const a of seen.auditRows) expect(JSON.stringify(a.metadata)).not.toMatch(/1500000|1\.500\.000|amount|vnd/i);
    expect(seen.preview).toEqual({ ok: true, kind: "payments", status: "committed", used: [] });
    expect(seen.undone).toMatchObject({ ok: true, counts: { rows: 1, paymentsRemoved: 1 } });
    expect(seen.after).toEqual([]);
    expect(seen.rowsAfterUndo).toEqual([{ status: "undone" }]);
  });

  it("refuses the undo once an imported payment was voided", async () => {
    const owner = ctx("owner");
    const { jobId } = await checkedJob(owner);
    for (const rowNumber of SKIP) await run(owner, (d) => chooseRowAction(d, owner, { jobId, rowNumber, action: "skip" }));
    const seen = await rolledBack(owner, async (d, tx) => {
      await commitImport(d, owner, { jobId }, labels);
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where import_job_id = ${jobId}`);
      await tx.execute(sql`select * from app_void_payment(${p.id}::uuid, 'nhập nhầm')`);
      const r = await undoImport(d, owner, { jobId });
      const still = await rows(tx, sql`select 1 from payment where import_job_id = ${jobId}`);
      return { r, still: still.length };
    });
    expect(seen.r).toMatchObject({ ok: false, status: 409, reason: "undoBlocked", used: [{ recordKind: "payment", reason: "voided" }] });
    expect(seen.still).toBe(1);
  });

  it("keeps HR and teachers out of payment jobs, previews, error files and history (AC6)", async () => {
    const { jobId } = await checkedJob(ctx("accountant"));
    for (const role of ["hr", "teacher"] as const) {
      const c = ctx(role);
      // HR may import teacher files (#177): it passes the first check, then the payments job is hidden from it (404)
      // and its history lists teacher imports only. Teachers get 403 everywhere.
      const listed = () => run(c, (d) => listImportRows(d, c, { jobId, afterRow: 0, limit: 10, problemsOnly: false }));
      const errors = () => run(c, (d) => errorFileRows(d, c, { jobId }));
      const history = () => run(c, (d) => importHistory(d, c));
      if (role === "hr") {
        expect(await listed()).toEqual({ ok: false, status: 404 });
        expect(await errors()).toEqual({ ok: false, status: 404 });
        expect(await history()).toEqual([]);
      } else {
        await expect(listed()).rejects.toBeInstanceOf(ForbiddenError);
        await expect(errors()).rejects.toBeInstanceOf(ForbiddenError);
        await expect(history()).rejects.toBeInstanceOf(ForbiddenError);
      }
      await expect(run(c, (d) => uploadImportFile(d, c, { branchId: B2, kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: csv() }))).rejects.toBeInstanceOf(ForbiddenError);
    }
    // And no row of the job reaches them below the service either (row-level security).
    for (const role of ["hr", "teacher"] as const) {
      const seen = await withTenant(ctx(role), (tx) => rows(tx, sql`select 1 from import_row where import_job_id = ${jobId}`), app.db);
      expect(seen).toEqual([]);
    }
  });

  it("keeps the accountant to payment jobs and sales of the other branch out", async () => {
    const accountant = ctx("accountant");
    await expect(run(accountant, (d) => uploadImportFile(d, accountant, { branchId: B2, kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: csv() }))).rejects.toBeInstanceOf(ForbiddenError);
    // Sales works in branch 2 only.
    const sales = ctx("sales");
    await expect(run(sales, (d) => uploadImportFile(d, sales, { branchId: B1, kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: csv() }))).rejects.toBeInstanceOf(ForbiddenError);
    const history = await run(accountant, (d) => importHistory(d, accountant));
    expect(history.every((j) => j.kind === "payments")).toBe(true);
  });
});

async function asTx(c: StaffContext): Promise<Tx> {
  // A tiny helper for one read in its own transaction.
  return { execute: (q: ReturnType<typeof sql>) => withTenant(c, (tx) => tx.execute(q), app.db) } as unknown as Tx;
}
