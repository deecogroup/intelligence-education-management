// The center's own student fields in a students import (#172, ADR 0025) through the service and DbImportRepository, as
// the APP role: sales at branch 2 imports, the owner defines the fields. Each test rolls back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { commitImport } from "@/features/import/commit";
import { customTarget } from "@/features/import/mapping";
import { DbImportRepository } from "@/features/import/repository";
import { chooseRowAction, runImportCheck, saveImportMapping, uploadImportFile, type ImportDeps } from "@/features/import/service";
import { undoImport } from "@/features/import/undo";
import { archiveStudentField, createStudentField } from "@/features/student-fields/service";
import { writeAudit } from "@/lib/audit/write";
import type { StaffContext } from "@/lib/auth/session";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const fillable = rec.students.find((s) => s.branchId === B2 && s.level === null)!;
const guardianOf = (studentId: string) => rec.guardians.find((g) => g.id === rec.studentGuardians.find((l) => l.studentId === studentId)!.guardianId)!;
const labels = { guardianFallbackName: (name: string) => `Phụ huynh của ${name}` };

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
const SALES = ctx("sales");
const OWNER = ctx("owner");

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
const depsFor = (tx: Tx, studentFields = true): ImportDeps => ({
  studentFields,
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
async function rolledBack<T>(fn: (tx: Tx, q: <R>(s: ReturnType<typeof sql>) => Promise<R[]>) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    OWNER,
    async (tx) => {
      out = await fn(tx, <R>(s: ReturnType<typeof sql>) => tx.execute(s) as unknown as Promise<R[]>);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const asOwner = (tx: Tx) => setRequestContext(tx, OWNER);
const asSales = (tx: Tx) => setRequestContext(tx, SALES);

const flags = { required: false, visibleToTeachers: false, visibleToHr: false };
async function field(tx: Tx, input: Record<string, unknown>) {
  const r = await createStudentField({ tx }, OWNER, { ...flags, ...input });
  if (!r.ok) throw new Error(JSON.stringify(r));
  const [def] = (await tx.execute(sql`select id::text, key from custom_field_definition where id = ${r.data.id}`)) as unknown as { id: string; key: string }[];
  return def;
}

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

const PHONE = "0100999201";

describe("students import with the center's own fields", () => {
  it("saves values on new students, fills only empty fields of an existing one, and undo removes what it filled", async () => {
    const seen = await rolledBack(async (tx, q) => {
      const note = await field(tx, { label: "Lưu ý riêng", type: "text" });
      const shift = await field(tx, { label: "Ca học", type: "list", options: ["Sáng", "Chiều"] });
      const mapping = ["studentFullName", "parentPhone", customTarget(note.key), customTarget(shift.key)];
      // The existing student already has a note; the shift is empty.
      await tx.execute(sql`update student set custom_fields = ${JSON.stringify({ [note.key]: "giữ nguyên" })}::jsonb where id = ${fillable.id}`);
      await asSales(tx);
      const d = depsFor(tx);
      const up = await uploadImportFile(d, SALES, {
        branchId: B2,
        fileName: "u.csv",
        contentType: "text/csv",
        bytes: strToU8(["Họ và tên,SĐT phụ huynh,Lưu ý riêng,CA HỌC", `Con Mới Một,${PHONE},Ghi chú A,sáng`, `${fillable.fullName},${guardianOf(fillable.id).phone},Ghi chú B,Chiều`].join("\n")),
      });
      if (!up.ok) throw new Error("upload failed");
      expect(up.customFields.map((f) => f.label)).toEqual(["Lưu ý riêng", "Ca học"]);
      expect(up.mapping).toEqual(["studentFullName", "parentPhone", customTarget(note.key), customTarget(shift.key)]);
      expect(await saveImportMapping(d, SALES, { jobId: up.jobId, mapping })).toEqual({ ok: true });
      const checked = await runImportCheck(d, SALES, { jobId: up.jobId });
      if (!checked.ok) throw new Error(JSON.stringify(checked));
      await chooseRowAction(d, SALES, { jobId: up.jobId, rowNumber: 3, action: "fill" });
      const committed = await commitImport(d, SALES, { jobId: up.jobId }, labels);
      const valuesOf = async () => ({
        created: await q<{ v: Record<string, unknown> }>(sql`select custom_fields as v from student where import_job_id = ${up.jobId}`),
        filled: await q<{ v: Record<string, unknown> }>(sql`select custom_fields as v from student where id = ${fillable.id}`),
      });
      const afterCommit = await valuesOf();
      const audit = await q<{ data: Record<string, unknown> }>(sql`select data from audit_log where action = 'import.student_filled' and entity_id = ${fillable.id}`);
      const undone = await undoImport(d, SALES, { jobId: up.jobId });
      return { note, shift, committed, afterCommit, audit, undone, afterUndo: await valuesOf() };
    });
    expect(seen.committed).toMatchObject({ ok: true, counts: { created: 1, filled: 1 } });
    expect(seen.afterCommit.created).toEqual([{ v: { [seen.note.key]: "Ghi chú A", [seen.shift.key]: expect.any(String) } }]);
    expect(seen.afterCommit.filled).toEqual([{ v: { [seen.note.key]: "giữ nguyên", [seen.shift.key]: expect.any(String) } }]);
    expect(seen.audit[0].data).toMatchObject({ fields: ["customFields"] });
    expect(JSON.stringify(seen.audit)).not.toMatch(/Ghi chú|Chiều|Sáng/);
    expect(seen.undone).toMatchObject({ ok: true, counts: { recordsRemoved: 1, fieldsCleared: 1 } });
    expect(seen.afterUndo.created).toEqual([]);
    expect(seen.afterUndo.filled).toEqual([{ v: { [seen.note.key]: "giữ nguyên" } }]);
  });

  it("a field removed after the check drops its values and does not fail the file; the feature off offers nothing", async () => {
    await rolledBack(async (tx, q) => {
      const note = await field(tx, { label: "Lưu ý riêng", type: "text" });
      const old = await field(tx, { label: "Trường cũ", type: "text" });
      await asSales(tx);
      const d = depsFor(tx);
      const up = await uploadImportFile(d, SALES, {
        branchId: B2,
        fileName: "u.csv",
        contentType: "text/csv",
        bytes: strToU8(["Họ và tên,SĐT phụ huynh,Lưu ý riêng,Trường cũ", `Con Mới Hai,${PHONE},A,B`].join("\n")),
      });
      if (!up.ok) throw new Error("upload failed");
      const mapping = ["studentFullName", "parentPhone", customTarget(note.key), customTarget(old.key)];
      expect(await saveImportMapping(d, SALES, { jobId: up.jobId, mapping })).toEqual({ ok: true });
      expect(await runImportCheck(d, SALES, { jobId: up.jobId })).toMatchObject({ ok: true });
      await asOwner(tx);
      const [{ version }] = await q<{ version: number }>(sql`select version from custom_field_definition where id = ${old.id}`);
      expect(await archiveStudentField({ tx }, OWNER, { id: old.id, version })).toMatchObject({ ok: true });
      await asSales(tx);
      expect(await commitImport(d, SALES, { jobId: up.jobId }, labels)).toMatchObject({ ok: true, counts: { created: 1 } });
      expect(await q(sql`select custom_fields as v from student where import_job_id = ${up.jobId}`)).toEqual([{ v: { [note.key]: "A" } }]);

      // Feature off: nothing is offered and a custom target is refused.
      const off = depsFor(tx, false);
      const up2 = await uploadImportFile(off, SALES, { branchId: B2, fileName: "u.csv", contentType: "text/csv", bytes: strToU8("Họ và tên,SĐT phụ huynh,Lưu ý riêng\nA,0100999202,x") });
      if (!up2.ok) throw new Error("upload failed");
      expect(up2.customFields).toEqual([]);
      expect(await saveImportMapping(off, SALES, { jobId: up2.jobId, mapping: ["studentFullName", "parentPhone", customTarget(note.key)] })).toMatchObject({ ok: false, status: 422 });
    });
  });
});
