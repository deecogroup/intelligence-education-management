// Import of classes (issue #177, ADR 0022) through the service and DbImportRepository, as the APP role under
// row-level security: createClass and the roster service do the writing, the #100 engine the clash checks.
// Each test commits (and undoes) inside one transaction that is rolled back, so the seed stays as it is.
// The database rules themselves are in schedule-import.test.ts.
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
const { teachers, classes } = A.records.schedule;
const [T_FIRST, T_B1] = teachers; // the second has home branch 1 only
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


const HEADER = "Mã lớp,Tên lớp,Khóa học,Giáo viên,Phòng,Khai giảng,Lịch học,Số buổi đã học,Mã học viên";
const MAPPING = ["classCode", "className", "courseName", "teacherFullName", "roomName", "startDate", "scheduleText", "sessionsHeld", "studentCode"];
const COURSE_B1 = "Giao tiếp B1 (Mẫu A)"; // students HVA0005, HVA0003 and HVA0013 have an active enrolment in it at branch 1, in no class
const COURSE_KIDS = "Tiếng Anh Thiếu nhi 1 (Mẫu A)"; // HVA0016 likewise; the seeded class TN1-A runs this course at branch 1
const TN1_A = classes.find((c) => c.code === "TN1-A")!;

async function checked(d: ImportDeps, c: StaffContext, lines: string[], mapping: (string | null)[] = MAPPING, branchId = B1) {
  const up = await uploadImportFile(d, c, { branchId, kind: "classes", fileName: "u.csv", contentType: "text/csv", bytes: strToU8([HEADER, ...lines].join("\n")) });
  if (!up.ok) throw new Error("upload failed");
  expect(await saveImportMapping(d, c, { jobId: up.jobId, mapping })).toEqual({ ok: true });
  const r = await runImportCheck(d, c, { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}
const rowsOf = async (d: ImportDeps, c: StaffContext, jobId: string) => {
  const r = await listImportRows(d, c, { jobId, afterRow: 0, limit: 100, problemsOnly: false });
  if (!r.ok) throw new Error("rows");
  return Object.fromEntries(r.items.map((i) => [i.rowNumber, i]));
};
const dmy = async (q: <R>(s: ReturnType<typeof sql>) => Promise<R[]>, offsetDays: number) =>
  (await q<{ d: string }>(sql`select to_char((now() at time zone 'Asia/Ho_Chi_Minh')::date + ${offsetDays}::int, 'DD/MM/YYYY') as d`))[0].d;

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

describe("classes import in the database", () => {
  it("creates a running class (sessions from today, numbered after the lessons held) and a future one with their students, then undoes both", async () => {
    const mgr = ctx("branch_manager");
    const out = await rolledBack(mgr, async (d, q) => {
      const past = await dmy(q, -28);
      const future = await dmy(q, 14);
      const { jobId, summary } = await checked(d, mgr, [
        `NHAP-A,Lớp nhập A,${COURSE_B1},${T_B1.fullName},Phòng 101,${past},T7 06:00-07:30,,HVA0005`,
        ",,,,,,,,HVA0003",
        `NHAP-B,Lớp nhập B,${COURSE_B1},${T_B1.fullName},Phòng 102,${future},T7 08:00-09:30,,HVA0013`,
      ]);
      const rows = await rowsOf(d, mgr, jobId);
      const done = await commitImport(d, mgr, { jobId }, labels);
      const cls = await q<{ code: string; status: string; job: string; prior: number; from: string | null; first_seq: number; n: number; first_day: string }>(sql`
        select c.code, c.status, c.import_job_id::text as job, c.prior_session_count as prior, c.sessions_from::text as "from",
               (select min(sequence_no) from class_session s where s.class_id = c.id) as first_seq,
               (select count(*)::int from class_session s where s.class_id = c.id) as n,
               (select (min(starts_at) at time zone 'Asia/Ho_Chi_Minh')::date::text from class_session s where s.class_id = c.id) as first_day
          from class c where c.import_job_id = ${jobId} order by c.code`);
      const places = await q<{ code: string; student_code: string; joined_on: string }>(sql`
        select c.code, st.student_code, ce.joined_on::text as joined_on
          from class_enrolment ce join class c on c.id = ce.class_id join student st on st.id = ce.student_id
         where c.import_job_id = ${jobId} order by c.code, st.student_code`);
      const resultRows = await q<{ row_number: number; status: string; has_class: boolean; has_place: boolean; undo: Record<string, unknown> }>(sql`
        select row_number, status, class_id is not null as has_class, class_enrolment_id is not null as has_place, undo_data as undo
          from import_row where import_job_id = ${jobId} order by row_number`);
      const audits = await q<{ action: string; n: number }>(sql`
        select action, count(*)::int as n from audit_log
         where action in ('class.created', 'class.student_added', 'import.committed') and (entity_id = ${jobId} or entity_id in (select id::text from class where import_job_id = ${jobId})
               or entity_id in (select ce.id::text from class_enrolment ce join class c on c.id = ce.class_id where c.import_job_id = ${jobId}))
         group by action order by action`);
      const committed = await q<{ data: Record<string, unknown> }>(sql`select data from audit_log where action = 'import.committed' and entity_id = ${jobId}`);
      const [{ length }] = await q<{ length: number }>(sql`select session_count as length from course where name = ${COURSE_B1}`);
      const preview = await previewUndo(d, mgr, { jobId });
      const undone = await undoImport(d, mgr, { jobId });
      const after = await q<{ classes: number; places: number; sessions: number; rows: number }>(sql`
        select (select count(*)::int from class where import_job_id = ${jobId}) as classes,
               (select count(*)::int from class_enrolment where class_id in (select class_id from import_row where import_job_id = ${jobId})) as places,
               (select count(*)::int from class_session where class_id in (select class_id from import_row where import_job_id = ${jobId})) as sessions,
               (select count(*)::int from import_row where import_job_id = ${jobId} and status = 'undone') as rows`);
      return { jobId, summary, rows, done, cls, places, resultRows, audits, committed, preview, undone, after, length };
    });
    expect(out.summary.classes).toEqual({ toCreate: 2, existing: 0, placements: 3, scheduleLater: 0, lessons: expect.any(Number), clashRows: 0, overMaxRows: 0 });
    // A teacher's hours outside their availability are a warning, never a block.
    expect(out.rows[2]).toMatchObject({ result: "warning", action: "create", classPlan: { code: "NHAP-A", maxStudents: 12, scheduleLater: false } });
    expect(out.rows[2].problems.map((p) => p.code)).toEqual(["teacherUnavailable"]);
    expect(out.rows[2].classPlan!.priorSessionCount).toBe(4); // four Saturdays in the four weeks before today
    expect(out.done).toMatchObject({ ok: true, counts: { created: 2, classesCreated: 2, placedCount: 3, skipped: 0 } });
    expect(out.cls).toMatchObject([
      { code: "NHAP-A", status: "open", job: out.jobId, prior: 4, first_seq: 5 },
      { code: "NHAP-B", status: "planned", job: out.jobId, prior: 0, first_seq: 1 },
    ]);
    // Sessions start from today on; a class that already runs has its first planned day set.
    expect(out.cls[0].first_day >= out.cls[0].from!).toBe(true);
    expect(out.cls[1].from).toBeNull();
    expect(out.cls.every((c) => c.n > 0)).toBe(true);
    expect(out.cls[0].n).toBe(out.length - 4); // the course's lessons, four of them held
    expect(out.cls[1].n).toBe(out.length);
    expect(out.places.map((p) => [p.code, p.student_code])).toEqual([["NHAP-A", "HVA0003"], ["NHAP-A", "HVA0005"], ["NHAP-B", "HVA0013"]]);
    expect(out.places[0].joined_on).toBe(out.cls[0].first_day); // never back in time
    expect(out.resultRows).toMatchObject([
      { row_number: 2, status: "imported", has_class: true, has_place: true, undo: { createdClass: true, placed: true } },
      { row_number: 3, status: "imported", has_class: true, has_place: true, undo: { placed: true } },
      { row_number: 4, status: "imported", has_class: true, has_place: true, undo: { createdClass: true, placed: true } },
    ]);
    expect(out.audits).toEqual([{ action: "class.created", n: 2 }, { action: "class.student_added", n: 3 }, { action: "import.committed", n: 1 }]);
    expect(out.committed[0].data).toMatchObject({ kind: "classes", classesCreated: 2, placedCount: 3 });
    expect(JSON.stringify(out.committed)).not.toMatch(/HVA00|Giao tiếp/);
    expect(out.preview).toMatchObject({ ok: true, status: "committed", used: [] });
    expect(out.undone).toMatchObject({ ok: true, counts: { classesRemoved: 2, placesRemoved: 3 } });
    expect(out.after[0]).toEqual({ classes: 0, places: 0, sessions: 0, rows: 3 });
  });

  it("adds students to a class that exists and never changes it; the undo takes only the place back", async () => {
    const mgr = ctx("branch_manager");
    const out = await rolledBack(mgr, async (d, q) => {
      const { jobId } = await checked(d, mgr, [`${TN1_A.code},Tên khác,${COURSE_KIDS},,,01/01/2020,T3 08:00-09:00,,HVA0016`]);
      const rows = await rowsOf(d, mgr, jobId);
      const before = await q<{ name: string; start_date: string }>(sql`select name, start_date::text from class where id = ${TN1_A.id}`);
      const done = await commitImport(d, mgr, { jobId }, labels);
      const after = await q<{ name: string; start_date: string }>(sql`select name, start_date::text from class where id = ${TN1_A.id}`);
      const place = await q<{ n: number }>(sql`select count(*)::int as n from class_enrolment ce join student st on st.id = ce.student_id where ce.class_id = ${TN1_A.id} and st.student_code = 'HVA0016'`);
      const undone = await undoImport(d, mgr, { jobId });
      const gone = await q<{ n: number }>(sql`select count(*)::int as n from class_enrolment ce join student st on st.id = ce.student_id where ce.class_id = ${TN1_A.id} and st.student_code = 'HVA0016'`);
      return { rows, before, done, after, place, undone, gone };
    });
    expect(out.rows[2]).toMatchObject({ result: "ready", action: "create", classPlan: null, roster: { studentCode: "HVA0016" } });
    expect(out.done).toMatchObject({ ok: true, counts: { created: 0, classesCreated: 0, placedCount: 1 } });
    expect(out.after).toEqual(out.before);
    expect(out.place[0].n).toBe(1);
    expect(out.undone).toMatchObject({ ok: true, counts: { classesRemoved: 0, placesRemoved: 1 } });
    expect(out.gone[0].n).toBe(0);
  });

  it("a room clash is an error, a teacher clash a question: only an owner or manager with a reason goes on, and it is audited", async () => {
    const mgr = ctx("branch_manager");
    const out = await rolledBack(mgr, async (d, q) => {
      // The day of the seeded class TN1-A's next lesson (Monday 18:00-19:30 in room 101, teacher 1).
      const [{ day }] = await q<{ day: string }>(sql`
        select to_char((min(starts_at) at time zone 'Asia/Ho_Chi_Minh')::date, 'DD/MM/YYYY') as day from class_session where class_id = ${TN1_A.id} and status = 'scheduled' and starts_at > now()`);
      const line = (code: string, room: string, teacher: string) => `${code},,${COURSE_B1},${teacher},${room},${day},T2 18:00-19:00,,`;
      const { jobId } = await checked(d, mgr, [line("TRUNG-PHONG", "Phòng 101", T_B1.fullName), line("TRUNG-GV", "Phòng 102", T_FIRST.fullName)]);
      const rows = await rowsOf(d, mgr, jobId);
      const unanswered = await commitImport(d, mgr, { jobId }, labels);
      await chooseRowAction(d, mgr, { jobId, rowNumber: 2, action: "skip" });
      await chooseRowAction(d, mgr, { jobId, rowNumber: 3, action: "create" });
      const sales = ctx("sales");
      const forbidden = await commitImport(d, sales, { jobId }, labels).catch((e) => e);
      const noReason = await commitImport(d, mgr, { jobId }, labels);
      const done = await commitImport(d, mgr, { jobId, classOverride: { clashReason: "manager_decision" } }, labels);
      const overrides = await q<{ data: Record<string, unknown> }>(sql`select data from audit_log where action = 'class.clash_overridden' and entity_id in (select id::text from class where import_job_id = ${jobId})`);
      return { rows, unanswered, forbidden, noReason, done, overrides };
    });
    expect(out.rows[2]).toMatchObject({ result: "error", action: null, actions: ["skip"] });
    expect(out.rows[2].problems).toContainEqual(expect.objectContaining({ code: "roomClash" }));
    expect(out.rows[3]).toMatchObject({ result: "warning", action: null, actions: ["create", "skip"] });
    expect(out.rows[3].problems).toContainEqual(expect.objectContaining({ code: "teacherClash" }));
    expect(out.unanswered).toMatchObject({ ok: false, status: 422, reason: "blocking" });
    expect(out.forbidden).toBeInstanceOf(ForbiddenError);
    expect(out.noReason).toMatchObject({ ok: false, status: 422, reason: "reasonRequired" });
    expect(out.done).toMatchObject({ ok: true, counts: { classesCreated: 1, skipped: 1 } });
    expect(out.overrides).toHaveLength(1);
    expect(out.overrides[0].data).toMatchObject({ reasonCode: "manager_decision", via: "class_created" });
  });

  it("schedule later: staff's slots and choice make a class with a pattern and no sessions", async () => {
    const mgr = ctx("branch_manager");
    const out = await rolledBack(mgr, async (d, q) => {
      const start = await dmy(q, 30);
      const { jobId } = await checked(d, mgr, [`LATER-01,,${COURSE_B1},Giáo viên không có,Phòng 101,${start},cuối tuần buổi chiều,,`]);
      const before = (await rowsOf(d, mgr, jobId))[2];
      await chooseRowAction(d, mgr, { jobId, rowNumber: 2, action: "create", corrections: { slots: [{ weekday: 6, startTime: "14:00", endTime: "15:30" }], scheduleLater: true } });
      const again = await runImportCheck(d, mgr, { jobId });
      const after = (await rowsOf(d, mgr, jobId))[2];
      const done = await commitImport(d, mgr, { jobId }, labels);
      const c = await q<{ status: string; sessions: number; patterns: number }>(sql`
        select status, (select count(*)::int from class_session where class_id = c.id) as sessions, (select count(*)::int from class_pattern where class_id = c.id) as patterns
          from class c where import_job_id = ${jobId}`);
      return { before, again, after, done, c };
    });
    expect(out.before).toMatchObject({ result: "error", action: null });
    expect(out.before.problems).toContainEqual(expect.objectContaining({ code: "scheduleUnreadable" }));
    expect(out.again.ok).toBe(true);
    expect(out.after).toMatchObject({ result: "warning", action: "create", corrections: { scheduleLater: true }, classPlan: { scheduleLater: true } }); // a new check keeps the fix
    expect(out.after.problems.map((p) => p.code)).toEqual(["teacherUnknown"]);
    expect(out.done).toMatchObject({ ok: true, counts: { classesCreated: 1, lessonsPlanned: 0 } });
    expect(out.c).toEqual([{ status: "planned", sessions: 0, patterns: 1 }]);
  });

  it("an undo is refused, naming the class, once a lesson of it was cancelled", async () => {
    const mgr = ctx("branch_manager");
    const r = await rolledBack(mgr, async (d, q) => {
      const start = await dmy(q, 7);
      const { jobId } = await checked(d, mgr, [`DA-DAY,,${COURSE_B1},${T_B1.fullName},Phòng 102,${start},T7 08:00-09:30,,HVA0005`]);
      await commitImport(d, mgr, { jobId }, labels);
      await q(sql`update class_session set status = 'cancelled' where id = (select id from class_session where class_id = (select id from class where import_job_id = ${jobId}) order by starts_at limit 1)`);
      const blocked = await undoImport(d, mgr, { jobId });
      const left = await q<{ n: number }>(sql`select count(*)::int as n from class where import_job_id = ${jobId}`);
      return { blocked, left };
    });
    expect(r.blocked).toMatchObject({ ok: false, status: 409, reason: "undoBlocked", used: expect.arrayContaining([expect.objectContaining({ recordKind: "class", reason: "schedule_changed" })]) });
    expect(r.left[0].n).toBe(1);
  });

  it("sales check a file with a teacher phone: no contact lookup (0175 refuses it to sales), staff pick the teacher by name", async () => {
    const sales = ctx("sales", [B1]);
    const mapping = MAPPING.map((k) => (k === "sessionsHeld" ? "teacherPhone" : k));
    const row = await rolledBack(sales, async (d) => {
      const { jobId } = await checked(d, sales, [`NHAP-S,Lớp nhập S,${COURSE_B1},${T_B1.fullName},Phòng 101,01/01/2030,T7 06:00-07:30,0900000001,`], mapping);
      return (await rowsOf(d, sales, jobId))[2];
    });
    expect(row.problems.map((p) => p.code)).toContain("teacherAmbiguous");
    expect(row.candidates?.map((c) => c.teacherId)).toContain(T_B1.id);
  });

  it("creates a running class of a course sold by months, up to the end of its months", async () => {
    const owner = ctx("owner");
    const out = await rolledBack(owner, async (d, q) => {
      const { jobId } = await checked(d, owner, [`NHAP-M,Lớp nhập M,Luyện thi theo tháng (Mẫu A),${T_FIRST.fullName},Phòng 201,${await dmy(q, -28)},T7 06:00-07:30,,`], MAPPING, B2);
      const rows = await rowsOf(d, owner, jobId);
      const done = await commitImport(d, owner, { jobId }, labels);
      const [c] = await q<{ prior: number; n: number }>(sql`select prior_session_count as prior, (select count(*)::int from class_session s where s.class_id = c.id) as n from class c where import_job_id = ${jobId}`);
      return { rows, done, c };
    });
    expect(out.done, JSON.stringify(out.rows[2])).toMatchObject({ ok: true, counts: { classesCreated: 1 } });
    expect(out.c.prior).toBe(4);
    expect(out.c.n).toBeGreaterThan(6); // three months of Saturdays, four of them held
    expect(out.c.n).toBeLessThan(11);
  });

  it("HR, the accountant and teachers get 403 at upload; sales may import classes", async () => {
    for (const role of ["hr", "accountant", "teacher"] as const) {
      await rolledBack(ctx(role), async (d) => {
        await expect(uploadImportFile(d, ctx(role), { branchId: B1, kind: "classes", fileName: "u.csv", contentType: "text/csv", bytes: strToU8(HEADER) })).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
    const sales = ctx("sales", [B1]);
    await rolledBack(sales, async (d) => {
      const up = await uploadImportFile(d, sales, { branchId: B1, kind: "classes", fileName: "u.csv", contentType: "text/csv", bytes: strToU8([HEADER, `X,,${COURSE_B1},,,01/01/2030,T2 08:00-09:00,,`].join("\n")) });
      expect(up.ok).toBe(true);
    });
  });
});

