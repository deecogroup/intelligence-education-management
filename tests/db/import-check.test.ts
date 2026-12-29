// Import check (issue #27) against the database: cross-branch duplicates through
// app_import_match_students, code clashes through app_student_codes_taken, stored rows, the
// summary and the audit entries, under row-level security. Runs as the APP role.
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { auditLog, importRow, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit/write";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { DbImportRepository } from "@/features/import/repository";
import {
  chooseRowAction,
  listImportRows,
  runImportCheck,
  saveImportMapping,
  uploadImportFile,
  type ImportDeps,
} from "@/features/import/service";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const guardianOf = (studentId: string) => {
  const link = rec.studentGuardians.find((l) => l.studentId === studentId)!;
  return rec.guardians.find((g) => g.id === link.guardianId)!;
};
// Seed: sales works in branch 2 only.
const inB1 = rec.students.find((s) => s.branchId === B1)!;
const inB2 = rec.students.find((s) => s.branchId === B2)!;

function ctx(role: StaffRole, t = A): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
const depsFor = (tx: Tx, audit: boolean): ImportDeps => ({
  storage,
  repo: new DbImportRepository(tx),
  newId: randomUUID,
  now: () => new Date(),
  // Audit entries are append-only, so only the rolled-back audit test writes them (the 0003
  // migration test refuses to run its down migration over import.* entries).
  audit: async (e) => {
    if (audit) {
      await writeAudit(tx, { action: e.action, entityType: "import_job", entityId: e.jobId, branchId: e.branchId, metadata: e.metadata });
    }
  },
});
const run = <T>(c: StaffContext, fn: (deps: ImportDeps) => Promise<T>) => withTenant(c, (tx) => fn(depsFor(tx, false)), app.db);

class Rollback extends Error {}

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

// Invented rows around seed (fake) students: row 2 repeats a branch-1 student, row 3 a
// branch-2 student, row 4 is a new child of a branch-2 family, row 5 reuses a seed code.
const csv = () =>
  strToU8(
    [
      "Mã HV,Họ và tên,SĐT phụ huynh",
      `,${inB1.fullName.toUpperCase()},${guardianOf(inB1.id).phone}`,
      `,${inB2.fullName},${guardianOf(inB2.id).phone}`,
      `,Học Viên Mới Hoàn Toàn,${guardianOf(inB2.id).phone}`,
      `${inB1.studentCode},Học Viên Khác,0100999999`,
    ].join("\n"),
  );

async function checkedJob(c: StaffContext, branchId = B2) {
  const up = await run(c, (d) => uploadImportFile(d, c, { branchId, fileName: "a.csv", contentType: "text/csv", bytes: csv() }));
  if (!up.ok) throw new Error("upload failed");
  await run(c, (d) => saveImportMapping(d, c, { jobId: up.jobId, mapping: ["studentCode", "studentFullName", "parentPhone"] }));
  const r = await run(c, (d) => runImportCheck(d, c, { jobId: up.jobId }));
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}

describe("import check in the database", () => {
  it("finds duplicates in other branches without revealing the record, and code clashes", async () => {
    const sales = ctx("sales");
    const { jobId, summary } = await checkedJob(sales);
    expect(summary).toMatchObject({ total: 4, crossBranchMatches: 1, error: 1, blocking: 1 });

    const page = await run(sales, (d) => listImportRows(d, sales, { jobId, afterRow: 0, limit: 50, problemsOnly: false }));
    if (!page.ok) throw new Error();
    const [r2, r3, r4, r5] = page.items;
    expect(r2.problems).toContainEqual({ code: "likelyDuplicateStudent", level: "warning", studentCode: inB1.studentCode, branchId: B1 });
    expect(r2.actions).toEqual(["skip"]);
    expect(r3.problems).toContainEqual({
      code: "likelyDuplicateStudent",
      level: "warning",
      studentId: inB2.id,
      studentCode: inB2.studentCode,
      branchId: B2,
    });
    expect(r3.actions).toEqual(["skip", "fill"]);
    expect(r4.problems.map((p) => p.code)).toContain("existingGuardian");
    expect(r4.result).toBe("ready");
    expect(r5.problems).toContainEqual({ field: "studentCode", code: "codeTaken", level: "error" });

    // The other-branch student stays invisible to a direct read afterwards.
    const visible = await withTenant(sales, (tx) => tx.execute(sql`select 1 from student where id = ${inB1.id}`), app.db);
    expect(visible).toHaveLength(0);

    expect(await run(sales, (d) => chooseRowAction(d, sales, { jobId, rowNumber: 3, action: "fill" }))).toMatchObject({ ok: true });
    const stored = await withTenant(
      sales,
      (tx) => tx.select().from(importRow).where(and(eq(importRow.importJobId, jobId), eq(importRow.rowNumber, 3))),
      app.db,
    );
    expect(stored[0]).toMatchObject({ action: "fill", studentId: inB2.id, status: "valid" });
  });

  it("writes counts-only audit entries for upload and check (rolled back)", async () => {
    const owner = ctx("owner");
    let entries: (typeof auditLog.$inferSelect)[] = [];
    await withTenant(
      owner,
      async (tx) => {
        const d = depsFor(tx, true);
        const up = await uploadImportFile(d, owner, { branchId: B2, fileName: "a.csv", contentType: "text/csv", bytes: csv() });
        if (!up.ok) throw new Error("upload failed");
        await saveImportMapping(d, owner, { jobId: up.jobId, mapping: ["studentCode", "studentFullName", "parentPhone"] });
        await runImportCheck(d, owner, { jobId: up.jobId });
        entries = await tx.select().from(auditLog).where(and(eq(auditLog.entityType, "import_job"), eq(auditLog.entityId, up.jobId)));
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    expect(entries.map((e) => e.action).sort()).toEqual(["import.checked", "import.uploaded"]);
    const checked = entries.find((e) => e.action === "import.checked")!;
    expect(checked.data).toEqual({ ready: 1, warning: 2, error: 1, duplicate: 2, crossBranchMatches: 0, lookups: 3 });
    expect(checked.branchId).toBe(B2);
  });

  it("strips other-branch records for a later viewer with fewer branches", async () => {
    const owner = ctx("owner");
    const { jobId } = await checkedJob(owner, B1);
    const manager = ctx("branch_manager"); // branch 1 only
    const page = await run(manager, (d) => listImportRows(d, manager, { jobId, afterRow: 0, limit: 50, problemsOnly: false }));
    if (!page.ok) throw new Error();
    const r3 = page.items.find((i) => i.rowNumber === 3)!; // the branch-2 student
    expect(r3.problems).toContainEqual({ code: "likelyDuplicateStudent", level: "warning", studentCode: inB2.studentCode, branchId: B2 });
    expect(r3.actions).toEqual(["skip"]);
    expect(await run(manager, (d) => chooseRowAction(d, manager, { jobId, rowNumber: 3, action: "fill" }))).toMatchObject({ status: 422 });
  });

  it("refuses other roles and hides the job from other centers and branches", async () => {
    const { jobId } = await checkedJob(ctx("sales"));
    for (const role of ["teacher", "accountant"] as const) {
      const c = ctx(role);
      // Refused by the permission map before the lookup (ForbiddenError: 403, audited by the route).
      await expect(run(c, (d) => runImportCheck(d, c, { jobId }))).rejects.toBeInstanceOf(ForbiddenError);
    }
    // HR imports teacher files (#177): it passes the first check and the job of another kind is hidden from it (404).
    const hr = ctx("hr");
    expect(await run(hr, (d) => runImportCheck(d, hr, { jobId }))).toEqual({ ok: false, status: 404 });
    const branchOne = ctx("branch_manager");
    expect(await run(branchOne, (d) => runImportCheck(d, branchOne, { jobId }))).toEqual({ ok: false, status: 404 });
    const other = ctx("owner", B);
    expect(await run(other, (d) => listImportRows(d, other, { jobId, afterRow: 0, limit: 5, problemsOnly: false }))).toEqual({
      ok: false,
      status: 404,
    });
  });
});
