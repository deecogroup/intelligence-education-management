// Import wizard persistence (issue #11): jobs and saved mappings in the database, under
// row-level security, through the same service the routes call. Runs as the APP role.
import { randomUUID } from "node:crypto";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { DbImportRepository } from "@/features/import/repository";
import { saveImportMapping, uploadImportFile, type ImportDeps } from "@/features/import/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
// Seed: the branch manager works in branch 1, sales in branch 2.

function ctx(role: StaffRole, t = A): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}

// Invented sample data. A random header makes each run's signature new, so runs do not
// depend on one another.
const csv = (tag: string) => strToU8(`Họ và tên,SĐT phụ huynh,Cột ${tag}\nHọc viên Thử,0100000001,x\n`);

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  try {
    await withTenant(c, async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    }, app.db);
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return out as T;
}
const run = <T>(c: StaffContext, fn: (deps: ImportDeps) => Promise<T>) =>
  withTenant(c, (tx) => fn({ storage, repo: new DbImportRepository(tx), newId: randomUUID, now: () => new Date(), audit: async () => {} }), app.db);

const upload = (c: StaffContext, branchId: string, bytes: Uint8Array) =>
  run(c, (d) => uploadImportFile(d, c, { branchId, fileName: "hoc-vien.csv", contentType: "text/csv", bytes }));

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

describe("import jobs and mappings in the database", () => {
  it("stores the job, saves the mapping on it and per branch, and suggests it for the same headers", async () => {
    const tag = randomUUID().slice(0, 8);
    const sales = ctx("sales");
    const first = await upload(sales, B2, csv(tag));
    if (!first.ok) throw new Error("upload failed");
    expect(first.mappingSource).toBe("suggested");

    const job = await run(sales, (d) => d.repo.getJob(A.id, first.jobId));
    expect(job).toMatchObject({ tenantId: A.id, branchId: B2, createdBy: sales.userId, status: "mapping", totalRows: 1, mapping: null });
    expect(job!.fileKey).toBe(`tenants/${A.id}/branches/${B2}/imports/${first.jobId}`);
    expect(await storage.get(A.id, job!.fileKey)).not.toBeNull();

    const mapping = ["studentFullName", "parentPhone", "notes"];
    expect(await run(sales, (d) => saveImportMapping(d, sales, { jobId: first.jobId, mapping }))).toEqual({ ok: true });
    expect((await run(sales, (d) => d.repo.getJob(A.id, first.jobId)))!.mapping).toEqual(mapping);

    // Same headers, same branch, another user: the saved mapping comes back.
    const second = await upload(ctx("owner"), B2, csv(tag));
    expect(second).toMatchObject({ ok: true, mappingSource: "saved", mapping });

    // Saving again replaces the branch's mapping instead of failing on the key.
    const changed = ["studentFullName", "parentPhone", null];
    if (!second.ok) throw new Error("upload failed");
    expect(await run(sales, (d) => saveImportMapping(d, sales, { jobId: second.jobId, mapping: changed }))).toEqual({ ok: true });
    expect(await upload(sales, B2, csv(tag))).toMatchObject({ mappingSource: "saved", mapping: changed });
  });

  it("keeps mappings per branch", async () => {
    const tag = randomUUID().slice(0, 8);
    const owner = ctx("owner");
    const one = await upload(owner, B1, csv(tag));
    if (!one.ok) throw new Error("upload failed");
    await run(owner, (d) => saveImportMapping(d, owner, { jobId: one.jobId, mapping: ["studentFullName", "parentPhone", "notes"] }));
    expect(await upload(owner, B2, csv(tag))).toMatchObject({ ok: true, mappingSource: "suggested" });
  });

  it("hides jobs from other centers, other branches and roles without access (404, not 403)", async () => {
    const sales = ctx("sales");
    const up = await upload(sales, B2, csv("x"));
    if (!up.ok) throw new Error("upload failed");
    const mapping = ["studentFullName", "parentPhone", null];

    // Another center's owner, even passing this center's id as the filter.
    const other = ctx("owner", B);
    expect(await run(other, (d) => d.repo.getJob(A.id, up.jobId))).toBeNull();
    expect(await run(other, (d) => saveImportMapping(d, { ...other }, { jobId: up.jobId, mapping }))).toEqual({ ok: false, status: 404 });

    // A user of this center without branch 2 (RLS hides the row).
    const branchOne = ctx("branch_manager");
    expect(await run(branchOne, (d) => saveImportMapping(d, branchOne, { jobId: up.jobId, mapping }))).toEqual({ ok: false, status: 404 });

    // Teachers and HR cannot see import jobs at all (RLS) and are refused first (403: the
    // permission map's ForbiddenError, which the route answers and audits); the accountant can
    // read records but not import.
    for (const role of ["teacher", "hr"] as const) {
      const c = ctx(role);
      expect(await run(c, (d) => d.repo.getJob(A.id, up.jobId))).toBeNull();
      // HR imports teacher files (#177, ADR 0022): a students job is hidden from it (404); teachers never import (403).
      const attempt = () => run(c, (d) => saveImportMapping(d, c, { jobId: up.jobId, mapping }));
      if (role === "hr") expect(await attempt()).toEqual({ ok: false, status: 404 });
      else await expect(attempt()).rejects.toBeInstanceOf(ForbiddenError);
    }
    const accountant = ctx("accountant");
    await expect(
      run(accountant, (d) => saveImportMapping(d, accountant, { jobId: up.jobId, mapping })),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses a teacher's upload before anything is written", async () => {
    const teacher = { ...ctx("teacher"), branchIds: [B1] };
    await expect(upload(teacher, B1, csv("t"))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("is backstopped by row-level security if the role check were skipped", async () => {
    const teacher = { ...ctx("teacher"), branchIds: [B1] };
    const repo = (tx: Tx) => new DbImportRepository(tx);
    await expect(
      rolledBack(teacher, (tx) =>
        repo(tx).createJob({
          id: randomUUID(),
          tenantId: A.id,
          branchId: B1,
          createdBy: teacher.userId,
          kind: "students",
          fileKey: `tenants/${A.id}/branches/${B1}/imports/x`,
          fileName: "a.csv",
          headers: ["a"],
          totalRows: 0,
          createdAt: new Date(),
        }),
      ),
    ).rejects.toThrow();
    const sales = ctx("sales");
    await expect(
      rolledBack(sales, (tx) =>
        repo(tx).saveMapping({
          tenantId: A.id,
          branchId: B1,
          kind: "students",
          headerSignature: "x",
          headers: ["x"],
          mapping: [null],
          updatedBy: sales.userId,
          updatedAt: new Date(),
        }),
      ),
    ).rejects.toThrow();
  });

  it("does not remap a job past the check step", async () => {
    // The seed's sample import is committed.
    const committed = A.records.importJob.job;
    const c = ctx("owner");
    const r = await run(c, (d) => saveImportMapping(d, c, { jobId: committed.id, mapping: committed.headers.map(() => null) }));
    expect(r).toEqual({ ok: false, status: 409 });
  });
});
