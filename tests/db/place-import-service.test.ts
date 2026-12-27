// Import of rooms and teachers (issue #177) through the service and DbImportRepository, as the APP role
// under row-level security. Each test commits (and undoes) inside one transaction that is rolled back, so the
// seed stays as it is. The database rules themselves are in schedule-import.test.ts.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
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
const [, T_B1] = A.records.schedule.teachers; // home branch 1 only
const labels = { guardianFallbackName: (name: string) => name };

function ctx(role: StaffRole, branchIds?: string[]): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? [B1, B2] : u.branchIds) };
}

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
const depsFor = (tx: Tx): ImportDeps => ({
  storage,
  repo: new DbImportRepository(tx),
  newId: randomUUID,
  now: () => new Date(),
  audit: async (e) => {
    const teacher = e.action === "import.teacher_linked";
    await writeAudit(tx, {
      action: e.action,
      entityType: teacher ? "teacher" : e.action === "import.student_filled" || e.action === "import.student_enrolled" ? "student" : "import_job",
      entityId: teacher ? e.teacherId : e.action === "import.student_filled" || e.action === "import.student_enrolled" ? e.studentId : e.jobId,
      branchId: e.branchId,
      metadata: e.metadata,
    });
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

async function checked(d: ImportDeps, c: StaffContext, branchId: string, kind: "rooms" | "teachers", lines: string[], mapping: (string | null)[]) {
  const up = await uploadImportFile(d, c, { branchId, kind, fileName: "u.csv", contentType: "text/csv", bytes: strToU8(lines.join("\n")) });
  if (!up.ok) throw new Error("upload failed");
  expect(await saveImportMapping(d, c, { jobId: up.jobId, mapping })).toEqual({ ok: true });
  const r = await runImportCheck(d, c, { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return up.jobId;
}

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

describe("rooms import in the database", () => {
  it("creates rooms labelled with the job, skips an existing one, and the undo removes only those", async () => {
    const mgr = ctx("branch_manager");
    const out = await rolledBack(mgr, async (d, q) => {
      const [{ name }] = await q<{ name: string }>(sql`select name from room where branch_id = ${B1} limit 1`);
      const jobId = await checked(d, mgr, B1, "rooms", ["Tên phòng,Sức chứa,Thiết bị", "Phòng Nhập Mẫu,14,Bảng trắng", `${name},9,`], ["roomName", "roomCapacity", "equipmentNote"]);
      const done = await commitImport(d, mgr, { jobId }, labels);
      const created = await q<{ name: string; capacity: number; import_job_id: string }>(sql`select name, capacity, import_job_id::text from room where import_job_id = ${jobId}`);
      const audit = await q<{ n: number }>(sql`select count(*)::int as n from audit_log where action = 'room.created' and entity_id in (select id::text from room where import_job_id = ${jobId})`);
      const preview = await previewUndo(d, mgr, { jobId });
      const undone = await undoImport(d, mgr, { jobId });
      const left = await q<{ n: number }>(sql`select count(*)::int as n from room where import_job_id = ${jobId} or name = 'Phòng Nhập Mẫu'`);
      return { done, created, audit, preview, undone, left, jobId };
    });
    expect(out.done).toMatchObject({ ok: true, counts: { created: 1, roomsCreated: 1, skipped: 1 } });
    expect(out.created).toEqual([{ name: "Phòng Nhập Mẫu", capacity: 14, import_job_id: out.jobId }]);
    expect(out.audit[0].n).toBe(1);
    expect(out.preview).toMatchObject({ ok: true, status: "committed", used: [] });
    expect(out.undone).toMatchObject({ ok: true, counts: { roomsRemoved: 1 } });
    expect(out.left[0].n).toBe(0);
  });

  it("the accountant, HR, sales and teachers get 403 at upload", async () => {
    for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
      await rolledBack(ctx(role), async (d) => {
        await expect(uploadImportFile(d, ctx(role), { branchId: B2, kind: "rooms", fileName: "u.csv", contentType: "text/csv", bytes: strToU8("a,b\nx,1") })).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
  });

  it("an undo is refused, naming the room, once a class uses it", async () => {
    const mgr = ctx("branch_manager");
    const r = await rolledBack(mgr, async (d, q) => {
      const jobId = await checked(d, mgr, B1, "rooms", ["Tên phòng,Sức chứa", "Phòng Dùng Thử,14"], ["roomName", "roomCapacity"]);
      await commitImport(d, mgr, { jobId }, labels);
      const [room] = await q<{ id: string }>(sql`select id::text from room where import_job_id = ${jobId}`);
      await q(sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, room_id)
                   values (${A.id}, ${B1}, ${A.records.courses[0].id}, 'PHONG-MAU', 'Lớp dùng phòng (mẫu)', current_date + 30, 5, ${room.id})`);
      return undoImport(d, mgr, { jobId });
    });
    expect(r).toMatchObject({ ok: false, status: 409, reason: "undoBlocked", used: [{ recordKind: "room", reason: "class" }] });
  });
});

describe("teachers import in the database", () => {
  const MAPPING = ["teacherFullName", "teacherPhone", "teacherEmail", "teacherLevels", "employmentType"];
  const HEADERS = "Họ và tên,SĐT,Email,Trình độ dạy,Hình thức";

  it("HR links an existing teacher of another branch, creates a new one with contact, then undoes both", async () => {
    // The seed has no teacher contacts: the owner part of the test gives T_B1 a phone (the importer may not write another home).
    const hr = ctx("hr", [B1, B2]);
    const out = await rolledBack(hr, async (d, q) => {
      await q(sql`insert into teacher_contact (tenant_id, teacher_id, phone) values (${A.id}, ${T_B1.id}, '0100000555')`);
      const jobId = await checked(
        d,
        hr,
        B2,
        "teachers",
        [HEADERS, `${T_B1.fullName},0100000555,gv.lien.ket@example.test,,`, "Giáo Viên Nhập Mới,0100000777,gv.moi@example.test,\"A1, B1\",Bán thời gian"],
        MAPPING,
      );
      const rows = await listImportRows(d, hr, { jobId, afterRow: 0, limit: 10, problemsOnly: false });
      const done = await commitImport(d, hr, { jobId }, labels);
      const linked = await q<{ branch_id: string }>(sql`select branch_id::text from teacher_branch where teacher_id = ${T_B1.id} order by 1`);
      const contact = await q<{ phone: string; email: string | null }>(sql`select phone, email from teacher_contact where teacher_id = ${T_B1.id}`);
      const created = await q<{ id: string; home_branch_id: string; levels: string[]; employment_type: string; import_job_id: string }>(
        sql`select id::text, home_branch_id::text, levels, employment_type, import_job_id::text from teacher where import_job_id = ${jobId}`,
      );
      const newContact = await q<{ phone: string; email: string }>(sql`select phone, email from teacher_contact where teacher_id = ${created[0].id}`);
      const audits = await q<{ action: string; data: Record<string, unknown> }>(sql`select action, data from audit_log where action in ('import.teacher_linked', 'import.committed') and (entity_id = ${jobId} or entity_id = ${T_B1.id}) order by action`);
      const undone = await undoImport(d, hr, { jobId });
      const afterBranches = await q<{ branch_id: string }>(sql`select branch_id::text from teacher_branch where teacher_id = ${T_B1.id} order by 1`);
      const afterContact = await q<{ phone: string; email: string | null }>(sql`select phone, email from teacher_contact where teacher_id = ${T_B1.id}`);
      const afterCreated = await q<{ n: number }>(sql`select count(*)::int as n from teacher where import_job_id = ${jobId}`);
      return { rows, done, linked, contact, created, newContact, audits, undone, afterBranches, afterContact, afterCreated };
    });
    if (!out.rows.ok) throw new Error("rows");
    expect(out.rows.items[0]).toMatchObject({ action: "link", teacherId: T_B1.id });
    expect(out.rows.items[0].candidates?.[0].matchedOn.sort()).toEqual(["name", "phone"]);
    expect(out.done).toMatchObject({ ok: true, counts: { created: 1, profilesCreated: 1, matchedCount: 1 } });
    expect(out.linked.map((l) => l.branch_id)).toContain(B2);
    expect(out.contact).toEqual([{ phone: "0100000555", email: "gv.lien.ket@example.test" }]);
    expect(out.created).toMatchObject([{ home_branch_id: B2, levels: ["A1", "B1"], employment_type: "part_time" }]);
    expect(out.newContact).toEqual([{ phone: "0100000777", email: "gv.moi@example.test" }]);
    expect(out.audits.map((a) => a.action)).toEqual(["import.committed", "import.teacher_linked"]);
    expect(JSON.stringify(out.audits)).not.toMatch(/0100000|example\.test/);
    expect(out.undone).toMatchObject({ ok: true, counts: { profilesRemoved: 1, matchesUndone: 1 } });
    expect(out.afterBranches.map((l) => l.branch_id)).toEqual([B1]);
    expect(out.afterContact).toEqual([{ phone: "0100000555", email: null }]);
    expect(out.afterCreated[0].n).toBe(0);
  });

  it("a possible match blocks the save until staff choose, and the chosen teacher must be a candidate", async () => {
    const hr = ctx("hr", [B1, B2]);
    const r = await rolledBack(hr, async (d, q) => {
      await q(sql`insert into teacher_contact (tenant_id, teacher_id, phone) values (${A.id}, ${T_B1.id}, '0100000556')`);
      // Same phone, another name.
      const jobId = await checked(d, hr, B2, "teachers", [HEADERS, "Một Người Khác,0100000556,,,"], MAPPING);
      const blocked = await commitImport(d, hr, { jobId }, labels);
      const stranger = await chooseRowAction(d, hr, { jobId, rowNumber: 2, action: "link", teacherId: randomUUID() });
      const chosen = await chooseRowAction(d, hr, { jobId, rowNumber: 2, action: "link", teacherId: T_B1.id });
      const done = await commitImport(d, hr, { jobId }, labels);
      return { blocked, stranger, chosen, done };
    });
    expect(r.blocked).toMatchObject({ ok: false, status: 422, reason: "blocking" });
    expect(r.stranger).toMatchObject({ ok: false, status: 422, reason: "teacherNotCandidate" });
    expect(r.chosen.ok).toBe(true);
    expect(r.done).toMatchObject({ ok: true, counts: { created: 0, matchedCount: 1 } });
  });

  it("sales, the accountant and teachers get 403; HR does not reach a students job", async () => {
    for (const role of ["sales", "accountant", "teacher"] as const) {
      await rolledBack(ctx(role), async (d) => {
        await expect(uploadImportFile(d, ctx(role), { branchId: B2, kind: "teachers", fileName: "u.csv", contentType: "text/csv", bytes: strToU8("a,b\nx,1") })).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
    const hr = ctx("hr");
    await rolledBack(hr, async (d) => {
      await expect(uploadImportFile(d, hr, { branchId: B2, kind: "students", fileName: "u.csv", contentType: "text/csv", bytes: strToU8("a,b\nx,1") })).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});
