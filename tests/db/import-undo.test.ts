// Import undo (issue #31, drizzle/0019_import_undo.sql): the "used" check
// app_import_used_records(), the guardian label (guardian.import_job_id) and its guard, the undo
// exception for guardians, the enrolment stamp in the enrolment DELETE exception, the student
// stamp of a deleted family link, the undo under 0018's student write rule, and the undo order
// of architecture.md §4 ("Migrated: import undo"). Runs as the APP role against the seed
// (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and teacher at both. Jobs are committed for real in beforeAll by branch-2 sales
// (an undo needs a commit made by an earlier transaction); every undo below rolls back, and
// afterAll removes what beforeAll wrote, as the owner.
import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { recordConsent, removeGuardian, updateGuardian, updateStudent } from "@/features/students/service";
import type { PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { endEnrolment } from "./end-enrolment";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const course = rec.courses.find((c) => c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
/** A branch-2 lead with no enrolment: the enrolments job sets them to enrolled. */
const leadB2 = rec.students.find((s) => s.branchId === B2 && s.status === "lead")!;
/** A branch-2 student who has left but has an active seed enrolment. */
const leftB2 = rec.students.find((s) => s.branchId === B2 && s.status === "left")!;

function ctx(role: StaffRole): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
}
const userId = (role: StaffRole) => A.users.find((x) => x.role === role)!.id;
const ownerOfB = (): RequestContext => {
  const u = B.users.find((x) => x.role === "owner")!;
  return { tenantId: B.id, userId: u.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
};

let app: { db: Db; close: () => Promise<void> };

async function rows<T = Record<string, unknown>>(tx: Db | Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

async function pgError(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; code?: string; cause?: { message?: string; code?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
/** Runs the statements in order in one transaction (rolled back) and returns the first error. */
const failsIn = (c: RequestContext, ...qs: ReturnType<typeof sql>[]) =>
  pgError(
    withTenant(
      c,
      async (tx) => {
        for (const q of qs) await tx.execute(q);
        throw new Error("no error");
      },
      app.db,
    ),
  );

/** Fake, unused phone (0 + 9 digits). */
const fakePhone = () => `09${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
const fakeCode = () => `UNDO${String(randomInt(0, 1_000_000_000)).padStart(9, "0")}`;

const newJob = (role: StaffRole, branchId: string, kind: "students" | "enrolments") =>
  sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
      values (${A.id}, ${branchId}, ${userId(role)}, ${kind}, 'imports/undo.xlsx', 'undo.xlsx', '{a}', 1, 'validated')
      returning id`;

/** Guardian of a new student: one the job creates (by key, shared within the job) or an existing id. */
type GuardianRef = { newKey: string } | { existingId: string };

/**
 * The commit of a students job in the caller's transaction (architecture.md §4, "Migrated:
 * import commit", with guardian.import_job_id from 0019): job committed, students labelled with
 * the job, new guardians labelled with the job, links, fills, import_row results.
 */
async function commitStudents(
  tx: Tx,
  branchId: string,
  spec: { students: GuardianRef[]; fills?: { studentId: string }[] },
  role: StaffRole = "sales",
) {
  const [job] = await rows<{ id: string }>(tx, newJob(role, branchId, "students"));
  const fills = spec.fills ?? [];
  let n = 2;
  for (let i = 0; i < spec.students.length; i++) {
    await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action)
        values (${A.id}, ${branchId}, ${job.id}, ${n++}, '{}', 'valid', 'create')`);
  }
  for (const f of fills) {
    await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id)
        values (${A.id}, ${branchId}, ${job.id}, ${n++}, '{}', 'valid', 'fill', ${f.studentId})`);
  }
  await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id} and status = 'validated'`);

  const studentIds: string[] = [];
  for (const [i] of spec.students.entries()) {
    const [s] = await rows<{ id: string }>(
      tx,
      // Adults (the file's date of birth), so the edit screen may unlink their only parent.
      sql`insert into student (tenant_id, branch_id, student_code, full_name, date_of_birth, import_job_id)
          values (${A.id}, ${branchId}, ${fakeCode()}, ${`Học viên hoàn tác ${i + 1} (dữ liệu mẫu)`}, '2000-01-01', ${job.id}) returning id`,
    );
    studentIds.push(s.id);
  }
  const guardianIds: Record<string, string> = {};
  for (const g of spec.students) {
    if ("newKey" in g && !guardianIds[g.newKey]) {
      const [row] = await rows<{ id: string }>(
        tx,
        sql`insert into guardian (tenant_id, full_name, phone, import_job_id)
            values (${A.id}, ${`Phụ huynh ${g.newKey} (dữ liệu mẫu)`}, ${fakePhone()}, ${job.id}) returning id`,
      );
      guardianIds[g.newKey] = row.id;
    }
  }
  const linked = spec.students.map((g) => ("newKey" in g ? guardianIds[g.newKey] : g.existingId));
  for (const [i, s] of studentIds.entries()) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
        values (${A.id}, ${s}, ${linked[i]}, 'other', true)`);
  }
  for (const f of fills) {
    await tx.execute(sql`update student set school = 'Trường mẫu', version = version + 1 where id = ${f.studentId} and school is null`);
  }
  n = 2;
  for (const [i, s] of studentIds.entries()) {
    const created = "newKey" in spec.students[i];
    await tx.execute(sql`update import_row set status = 'imported', student_id = ${s}, guardian_id = ${linked[i]},
        undo_data = ${JSON.stringify({ createdStudent: true, createdGuardian: created })}::jsonb
        where import_job_id = ${job.id} and row_number = ${n++}`);
  }
  for (let i = 0; i < fills.length; i++) {
    await tx.execute(sql`update import_row set status = 'imported', undo_data = '{"filled": ["school"]}'::jsonb
        where import_job_id = ${job.id} and row_number = ${n++}`);
  }
  return { jobId: job.id, studentIds, guardianIds };
}

type Line = { studentId: string; status: "active" | "finished"; priceVnd: number | null };

/** The commit of an enrolments job (architecture.md §4, "Migrated: enrolment import"). */
async function commitEnrolments(tx: Tx, branchId: string, lines: Line[], role: StaffRole = "sales") {
  const [job] = await rows<{ id: string }>(tx, newJob(role, branchId, "enrolments"));
  for (const [i, l] of lines.entries()) {
    await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id)
        values (${A.id}, ${branchId}, ${job.id}, ${i + 2}, '{}', 'valid', 'create', ${l.studentId})`);
  }
  await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id} and status = 'validated'`);
  const enrolmentIds: string[] = [];
  for (const [i, l] of lines.entries()) {
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, status, source, import_job_id)
          values (${A.id}, ${branchId}, ${l.studentId}, ${course.id}, '2025-01-06', ${l.status}, 'import', ${job.id})
          returning id`,
    );
    enrolmentIds.push(e.id);
    if (l.priceVnd !== null) {
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, agreed_price_vnd, created_by)
          values (${A.id}, ${branchId}, ${e.id}, ${l.priceVnd}, ${userId(role)})`);
    }
    const [before] = await rows<{ status: string; leavingReason: string | null; leavingNote: string | null }>(
      tx,
      sql`select status, leaving_reason as "leavingReason", leaving_note as "leavingNote" from student where id = ${l.studentId}`,
    );
    const changed = l.status === "active" && before.status !== "enrolled";
    if (changed) {
      await tx.execute(sql`update student set status = 'enrolled', leaving_reason = null, leaving_note = null, version = version + 1
          where id = ${l.studentId}`);
    }
    await tx.execute(sql`update import_row set status = 'imported', enrolment_id = ${e.id},
        undo_data = ${JSON.stringify({ createdEnrolment: true, ...(changed ? { previousStudentStatus: before } : {}) })}::jsonb
        where import_job_id = ${job.id} and row_number = ${i + 2}`);
  }
  return { jobId: job.id, enrolmentIds };
}

type Used = { record_kind: string; record_id: string; student_id: string | null; reason: string };
const usedRecords = (tx: Tx, jobId: string) =>
  rows<Used>(tx, sql`select * from app_import_used_records(${jobId})`);

/** The service's guardian delete: the job's guardians that no student links to any more. */
const deleteJobGuardians = (tx: Tx, jobId: string) =>
  rows<{ id: string }>(
    tx,
    sql`delete from guardian g where g.import_job_id = ${jobId}
          and not exists (select 1 from student_guardian sg where sg.tenant_id = g.tenant_id and sg.guardian_id = g.id)
        returning id`,
  );

/**
 * The undo in the caller's transaction, in the order the service runs it (architecture.md §4,
 * "Migrated: import undo"). Returns what each step touched; refuses (returns `used`) when the
 * check finds used records.
 */
async function undo(tx: Tx, jobId: string) {
  const used = await usedRecords(tx, jobId);
  if (used.length > 0) return { used };
  const job = await rows<{ undone_by: string; kind: string }>(
    tx,
    sql`update import_job set status = 'undone' where id = ${jobId} and status = 'committed' returning undone_by, kind`,
  );
  if (job.length !== 1) return { used, job: 0 };
  const enrolments = await rows(tx, sql`delete from enrolment where import_job_id = ${jobId} returning id`);
  const restored = await rows(
    tx,
    sql`update student s set status = r.undo_data -> 'previousStudentStatus' ->> 'status',
               leaving_reason = r.undo_data -> 'previousStudentStatus' ->> 'leavingReason',
               leaving_note = r.undo_data -> 'previousStudentStatus' ->> 'leavingNote',
               version = s.version + 1
          from import_row r
         where r.import_job_id = ${jobId} and r.undo_data ? 'previousStudentStatus'
           and s.tenant_id = r.tenant_id and s.id = r.student_id and s.status = 'enrolled'
        returning s.id`,
  );
  const students = await rows(tx, sql`delete from student where import_job_id = ${jobId} returning id`);
  const guardians = await deleteJobGuardians(tx, jobId);
  const cleared = await rows(
    tx,
    sql`update student s set school = null, version = s.version + 1
          from import_row r
         where r.import_job_id = ${jobId} and r.undo_data -> 'filled' ? 'school'
           and s.tenant_id = r.tenant_id and s.id = r.student_id
        returning s.id`,
  );
  const importRows = await rows(
    tx,
    sql`update import_row set status = 'undone' where import_job_id = ${jobId} and status = 'imported' returning 1`,
  );
  return {
    used,
    job: job.length,
    undoneBy: job[0].undone_by,
    enrolments: enrolments.length,
    restored: restored.length,
    students: students.length,
    guardians: guardians.length,
    cleared: cleared.length,
    rows: importRows.length,
  };
}

const exists = async (tx: Tx, table: "student" | "guardian" | "enrolment", id: string) =>
  (await rows(tx, sql`select 1 from ${sql.identifier(table)} where id = ${id}`)).length === 1;

// Committed in beforeAll (branch 2, sales; E2 by the owner):
// pre:  a hand-entered student and guardian (gPre), and a hand-entered left student (stLeft)
// S1:   students [0],[1] -> new guardian "a"; [2] -> new guardian "b"; [3] -> gPre (existing);
//       fills an existing lead's empty school
// S2:   [0] -> S1's guardian "b" (a sibling of a later file); [1] -> new guardian "c", which is
//       edited by hand in a later transaction
// E1:   leadB2 active (price written by the commit), stLeft active (no price)
// E2:   leftB2 finished (priced), committed by the owner (leftB2 is overdue, 0056); the
//       enrolment's end date is edited by hand later (by sales)
let pre: { studentId: string; guardianId: string; leftId: string };
let s1: Awaited<ReturnType<typeof commitStudents>>;
let s2: Awaited<ReturnType<typeof commitStudents>>;
let e1: Awaited<ReturnType<typeof commitEnrolments>>;
let e2: Awaited<ReturnType<typeof commitEnrolments>>;
let filledId: string;
let classB2: string;

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  expect(course).toBeDefined();
  expect(leadB2).toBeDefined();
  expect(leftB2).toBeDefined();
  const sales = ctx("sales");
  pre = await withTenant(
    sales,
    async (tx) => {
      const [s] = await rows<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name)
            values (${A.id}, ${B2}, ${fakeCode()}, 'Học viên có sẵn (dữ liệu mẫu)') returning id`,
      );
      const [g] = await rows<{ id: string }>(
        tx,
        sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh có sẵn (dữ liệu mẫu)', ${fakePhone()}) returning id`,
      );
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
          values (${A.id}, ${s.id}, ${g.id}, 'mother', true)`);
      const [l] = await rows<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name, status, leaving_reason, leaving_note)
            values (${A.id}, ${B2}, ${fakeCode()}, 'Học viên đã nghỉ (dữ liệu mẫu)', 'left', 'moved', 'Chuyển nhà') returning id`,
      );
      return { studentId: s.id, guardianId: g.id, leftId: l.id };
    },
    app.db,
  );
  // The lead whose empty school S1 fills: hand-entered here, so restoring it in afterAll is a delete.
  filledId = await withTenant(
    sales,
    async (tx) =>
      (
        await rows<{ id: string }>(
          tx,
          sql`insert into student (tenant_id, branch_id, student_code, full_name)
              values (${A.id}, ${B2}, ${fakeCode()}, 'Học viên được bổ sung (dữ liệu mẫu)') returning id`,
        )
      )[0].id,
    app.db,
  );
  s1 = await withTenant(
    sales,
    (tx) =>
      commitStudents(tx, B2, {
        students: [{ newKey: "a" }, { newKey: "a" }, { newKey: "b" }, { existingId: pre.guardianId }],
        fills: [{ studentId: filledId }],
      }),
    app.db,
  );
  s2 = await withTenant(
    sales,
    (tx) => commitStudents(tx, B2, { students: [{ existingId: s1.guardianIds.b }, { newKey: "c" }] }),
    app.db,
  );
  await withTenant(
    sales,
    (tx) => tx.execute(sql`update guardian set email = 'sua-tay@example.com', version = version + 1 where id = ${s2.guardianIds.c}`),
    app.db,
  );
  e1 = await withTenant(
    sales,
    (tx) =>
      commitEnrolments(tx, B2, [
        { studentId: leadB2.id, status: "active", priceVnd: 4_000_000 },
        { studentId: pre.leftId, status: "active", priceVnd: null },
      ]),
    app.db,
  );
  // leftB2's active seed enrolment has overdue tuition, so a salesperson's import of them is
  // refused (enrolment_overdue_guard, 0056, defaults row 143); the owner imports this history.
  e2 = await withTenant(
    ctx("owner"),
    (tx) => commitEnrolments(tx, B2, [{ studentId: leftB2.id, status: "finished", priceVnd: 3_000_000 }], "owner"),
    app.db,
  );
  await withTenant(
    sales,
    (tx) => tx.execute(endEnrolment(e2.enrolmentIds[0], "finished", "2025-06-30")),
    app.db,
  );
  const [cls] = await withTenant(
    ctx("owner"),
    (tx) => rows<{ id: string }>(tx, sql`select id from class where branch_id = ${B2} and course_id = ${course.id} limit 1`),
    app.db,
  );
  classB2 = cls?.id;
});

afterAll(async () => {
  if (!app) return;
  await withTenant(
    ctx("owner"),
    async (tx) => {
      for (const job of [e1, e2]) {
        if (job) await tx.execute(sql`delete from enrolment where import_job_id = ${job.jobId}`);
      }
      await tx.execute(sql`update student set status = 'lead', leaving_reason = null, leaving_note = null where id = ${leadB2.id}`);
      const studentIds = [...(s1?.studentIds ?? []), ...(s2?.studentIds ?? []), pre?.studentId, pre?.leftId, filledId].filter(Boolean);
      for (const id of studentIds) await tx.execute(sql`delete from student where id = ${id}`);
      const guardianIds = [...Object.values(s1?.guardianIds ?? {}), ...Object.values(s2?.guardianIds ?? {}), pre?.guardianId].filter(Boolean);
      for (const id of guardianIds) await tx.execute(sql`delete from guardian where id = ${id}`);
      for (const job of [s1, s2, e1, e2]) {
        if (job) await tx.execute(sql`delete from import_job where id = ${job.jobId}`);
      }
    },
    app.db,
  );
  await app.close();
});

describe("stamps and labels written by a commit", () => {
  it("student, student_guardian and enrolment carry the writing transaction; guardians the job that created them", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => ({
      students: await rows<{ ok: boolean }>(
        tx,
        sql`select s.last_write_xact = j.committed_xact as ok from student s join import_job j on j.id = s.import_job_id
            where s.import_job_id = ${s1.jobId}`,
      ),
      links: await rows<{ ok: boolean }>(
        tx,
        sql`select sg.last_write_xact = j.committed_xact as ok from student_guardian sg
              join student s on s.id = sg.student_id join import_job j on j.id = s.import_job_id
            where s.import_job_id = ${s1.jobId}`,
      ),
      enrolments: await rows<{ ok: boolean }>(
        tx,
        sql`select e.last_write_xact = j.committed_xact as ok from enrolment e join import_job j on j.id = e.import_job_id
            where e.import_job_id = ${e1.jobId}`,
      ),
      labels: await rows<{ id: string }>(tx, sql`select id from guardian where import_job_id = ${s1.jobId} order by id`),
      preLabel: await rows<{ job: string | null }>(tx, sql`select import_job_id as job from guardian where id = ${pre.guardianId}`),
      forged: await rows<{ mine: boolean }>(
        tx,
        sql`update student set last_write_xact = '1'::xid8 where id = ${pre.studentId}
            returning last_write_xact = pg_current_xact_id() as mine`,
      ),
    }));
    expect(r.students.map((x) => x.ok)).toEqual([true, true, true, true]);
    expect(r.links.map((x) => x.ok)).toEqual([true, true, true, true]);
    expect(r.enrolments.map((x) => x.ok)).toEqual([true, true]);
    expect(r.labels.map((x) => x.id)).toEqual([s1.guardianIds.a, s1.guardianIds.b].sort());
    expect(r.preLabel).toEqual([{ job: null }]);
    expect(r.forged).toEqual([{ mine: true }]);
  });

  it("guardian.import_job_id is set only by the commit of a students job, on a new guardian", async () => {
    // An existing guardian cannot be labelled, whoever asks.
    for (const role of ["sales", "owner"] as const) {
      const e = await failsIn(ctx(role), sql`update guardian set import_job_id = ${s1.jobId} where id = ${pre.guardianId}`);
      expect(e.code, role).toBe("23514");
    }
    // A label is not moved to another job either.
    const moved = await failsIn(ctx("sales"), sql`update guardian set import_job_id = ${s2.jobId} where id = ${s1.guardianIds.a}`);
    expect(moved.code).toBe("23514");
    // A new guardian labelled with a job committed by an earlier transaction.
    const late = await failsIn(
      ctx("sales"),
      sql`insert into guardian (tenant_id, full_name, phone, import_job_id) values (${A.id}, 'X (dữ liệu mẫu)', ${fakePhone()}, ${s1.jobId})`,
    );
    expect(late.code).toBe("23514");
    // A job committed in this transaction, but an enrolments job.
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const [j] = await rows<{ id: string }>(tx, newJob("sales", B2, "enrolments"));
      await tx.execute(sql`update import_job set status = 'committed' where id = ${j.id}`);
      return pgError(
        tx.execute(sql`insert into guardian (tenant_id, full_name, phone, import_job_id) values (${A.id}, 'X (dữ liệu mẫu)', ${fakePhone()}, ${j.id})`),
      );
    });
    expect(r.code).toBe("23514");
    // Clearing a label is allowed (the foreign key's ON DELETE SET NULL).
    const cleared = await inRolledBack(ctx("sales"), (tx) =>
      rows(tx, sql`update guardian set import_job_id = null where id = ${s1.guardianIds.a} returning 1`),
    );
    expect(cleared).toHaveLength(1);
  });
});

describe("undo of a students job", () => {
  for (const role of ["sales", "owner"] as const) {
    it(`removes the job's students, links and new guardians, keeps existing guardians and job B's records (${role})`, async () => {
      const r = await inRolledBack(ctx(role), async (tx) => {
        const result = await undo(tx, s1.jobId);
        const [job] = await rows<{ status: string; undone_by: string; undone_at: unknown }>(
          tx,
          sql`select status, undone_by, undone_at from import_job where id = ${s1.jobId}`,
        );
        const [filled] = await rows<{ school: string | null }>(tx, sql`select school from student where id = ${filledId}`);
        return {
          result,
          job,
          filledSchool: filled.school,
          studentsLeft: await rows(tx, sql`select id from student where import_job_id = ${s1.jobId}`),
          links: await rows(tx, sql`select 1 from student_guardian where student_id in (${sql.join(s1.studentIds.map((id) => sql`${id}`), sql`, `)})`),
          gA: await exists(tx, "guardian", s1.guardianIds.a),
          gB: await exists(tx, "guardian", s1.guardianIds.b),
          gPre: await exists(tx, "guardian", pre.guardianId),
          preStudent: await exists(tx, "student", pre.studentId),
          jobBStudents: await rows(tx, sql`select id from student where import_job_id = ${s2.jobId}`),
          jobBLink: await rows(tx, sql`select 1 from student_guardian where student_id = ${s2.studentIds[0]} and guardian_id = ${s1.guardianIds.b}`),
          rowStudents: await rows(tx, sql`select student_id from import_row where import_job_id = ${s1.jobId} and student_id is not null and status = 'undone'`),
        };
      });
      expect(r.result).toEqual({
        used: [],
        job: 1,
        undoneBy: userId(role),
        enrolments: 0,
        restored: 0,
        students: 4,
        guardians: 1, // "a"; "b" is still linked to job B's student
        cleared: 1,
        rows: 5,
      });
      expect(r.job.status).toBe("undone");
      expect(r.job.undone_by).toBe(userId(role));
      expect(r.job.undone_at).not.toBeNull();
      expect(r.filledSchool).toBeNull();
      expect(r.studentsLeft).toEqual([]);
      expect(r.links).toEqual([]);
      expect(r.gA).toBe(false);
      // Kept: linked to job B's student, and the guardian that existed before the job.
      expect(r.gB).toBe(true);
      expect(r.gPre).toBe(true);
      expect(r.preStudent).toBe(true);
      expect(r.jobBStudents).toHaveLength(2);
      expect(r.jobBLink).toHaveLength(1);
      // The deleted students' row references were cleared (ON DELETE SET NULL); only the fill row keeps its student.
      expect(r.rowStudents).toEqual([{ student_id: filledId }]);
    });
  }
});

describe("undo of an enrolments job", () => {
  it("removes the job's enrolments and price rows and restores the previous statuses", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const result = await undo(tx, e1.jobId);
      return {
        result,
        enrolments: await rows(tx, sql`select id from enrolment where import_job_id = ${e1.jobId}`),
        prices: await rows(tx, sql`select 1 from enrolment_price where enrolment_id in (${sql.join(e1.enrolmentIds.map((id) => sql`${id}`), sql`, `)})`),
        students: await rows(
          tx,
          sql`select id, status, leaving_reason, leaving_note from student where id in (${leadB2.id}, ${pre.leftId}) order by status`,
        ),
      };
    });
    expect(r.result).toMatchObject({ used: [], job: 1, enrolments: 2, restored: 2, students: 0, guardians: 0, rows: 2 });
    expect(r.enrolments).toEqual([]);
    expect(r.prices).toEqual([]);
    expect(r.students).toEqual([
      { id: leadB2.id, status: "lead", leaving_reason: null, leaving_note: null },
      { id: pre.leftId, status: "left", leaving_reason: "moved", leaving_note: "Chuyển nhà" },
    ]);
  });
});

describe("app_import_used_records", () => {
  const sorted = (xs: Used[]) =>
    xs.map((x) => `${x.record_kind}:${x.record_id}:${x.student_id}:${x.reason}`).sort();
  const entry = (kind: string, id: string, studentId: string | null, reason: string) => `${kind}:${id}:${studentId}:${reason}`;

  it("reports an enrolment, a class place, consent and a hand edit on a students job", async () => {
    expect(classB2, "seed has a branch-2 class of the course").toBeDefined();
    const [st0, st1, st2] = s1.studentIds;
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B2}, ${st0}, ${course.id}, '2025-02-03') returning id`,
      );
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${A.id}, ${B2}, ${classB2}, ${e.id}, ${st0}, '2025-02-03')`);
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
          values (${A.id}, ${st1}, ${s1.guardianIds.a}, 'portal', 'granted', 'staff', 'v1', ${userId("owner")})`);
      await tx.execute(sql`update student set learning_goal = 'Sửa tay', version = version + 1 where id = ${st2}`);
      return usedRecords(tx, s1.jobId);
    });
    expect(sorted(r)).toEqual(
      [
        entry("guardian", s1.guardianIds.a, st0, "consent"),
        entry("guardian", s1.guardianIds.a, st1, "consent"),
        entry("student", st0, st0, "class"),
        entry("student", st0, st0, "enrolment"),
        entry("student", st1, st1, "consent"),
        entry("student", st2, st2, "edited"),
      ].sort(),
    );
  });

  it("reports a hand-edited guardian and a filled student edited later", async () => {
    // S2's guardian "c" was edited by hand after the commit (beforeAll).
    const r2 = await inRolledBack(ctx("sales"), (tx) => usedRecords(tx, s2.jobId));
    expect(sorted(r2)).toEqual([entry("guardian", s2.guardianIds.c, s2.studentIds[1], "edited")]);
    const r1 = await inRolledBack(ctx("sales"), async (tx) => {
      await tx.execute(sql`update student set grade = '5', version = version + 1 where id = ${filledId}`);
      return usedRecords(tx, s1.jobId);
    });
    expect(sorted(r1)).toEqual([entry("student", filledId, filledId, "edited")]);
  });

  it("reports a later price revision, a hand-edited enrolment and an active enrolment from elsewhere", async () => {
    const [leadEnrolment, leftEnrolment] = e1.enrolmentIds;
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by)
          values (${A.id}, ${B2}, ${leadEnrolment}, 2, 3500000, ${userId("owner")})`);
      // A first price entered by hand later is a hand edit too.
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by)
          values (${A.id}, ${B2}, ${leftEnrolment}, 1, 3000000, ${userId("owner")})`);
      await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B2}, ${leadB2.id}, ${course.id}, '2025-03-03')`);
      return usedRecords(tx, e1.jobId);
    });
    expect(sorted(r)).toEqual(
      [
        entry("enrolment", leadEnrolment, leadB2.id, "price_changed"),
        entry("enrolment", leftEnrolment, pre.leftId, "price_changed"),
        entry("student", leadB2.id, leadB2.id, "enrolment"),
      ].sort(),
    );
    const edited = await inRolledBack(ctx("sales"), (tx) => usedRecords(tx, e2.jobId));
    expect(sorted(edited)).toEqual([entry("enrolment", e2.enrolmentIds[0], leftB2.id, "edited")]);
  });

  it("locks the job's records and restores the caller's branches", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      await usedRecords(tx, s1.jobId);
      return {
        branches: await rows<{ b: string }>(tx, sql`select current_setting('app.branch_ids') as b`),
        b1Students: await rows(tx, sql`select 1 from student where branch_id = ${B1} limit 1`),
      };
    });
    expect(r.branches).toEqual([{ b: ctx("sales").branchIds.join(",") }]);
    expect(r.b1Students).toEqual([]);
  });
});

describe("who may undo", () => {
  it("another branch's or another tenant's job: not found, nothing undone or deleted", async () => {
    const nf = await failsIn(ctx("branch_manager"), sql`select * from app_import_used_records(${s1.jobId})`);
    expect(nf.code).toBe("P0002");
    const r = await inRolledBack(ctx("branch_manager"), async (tx) => ({
      job: await rows(tx, sql`update import_job set status = 'undone' where id = ${s1.jobId} returning 1`),
      students: await rows(tx, sql`delete from student where import_job_id = ${s1.jobId} returning 1`),
      enrolments: await rows(tx, sql`delete from enrolment where import_job_id = ${e1.jobId} returning 1`),
    }));
    expect(r).toEqual({ job: [], students: [], enrolments: [] });
    const otherTenant = await failsIn(ownerOfB(), sql`select * from app_import_used_records(${s1.jobId})`);
    expect(otherTenant.code).toBe("P0002");
    const r2 = await inRolledBack(ownerOfB(), async (tx) => ({
      job: await rows(tx, sql`update import_job set status = 'undone' where id = ${s1.jobId} returning 1`),
      guardians: await rows(tx, sql`delete from guardian where import_job_id = ${s1.jobId} returning 1`),
    }));
    expect(r2).toEqual({ job: [], guardians: [] });
  });

  it("teacher, HR and accountant are refused", async () => {
    for (const role of ["teacher", "hr", "accountant"] as const) {
      const e = await failsIn(ctx(role), sql`select * from app_import_used_records(${s1.jobId})`);
      // HR may undo teacher files (0175), so it is told what it sees: no such job.
      expect(e.code, role).toBe(role === "hr" ? "P0002" : "42501");
    }
    // The accountant sees the job (student records) but may not undo it; teacher and HR do not see it.
    const acc = await failsIn(ctx("accountant"), sql`update import_job set status = 'undone' where id = ${s1.jobId}`);
    expect(acc.code).toBe("42501");
    for (const role of ["teacher", "hr"] as const) {
      const r = await inRolledBack(ctx(role), (tx) =>
        rows(tx, sql`update import_job set status = 'undone' where id = ${s1.jobId} returning 1`),
      );
      expect(r, role).toEqual([]);
    }
  });
});

describe("the undo exceptions cannot delete outside the job", () => {
  it("a job's guardian is not deleted outside its undo transaction", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      await tx.execute(sql`delete from student where id in (${s1.studentIds[0]}, ${s1.studentIds[1]})`);
      return rows(tx, sql`delete from guardian where id = ${s1.guardianIds.a} returning 1`);
    });
    expect(r).toEqual([]);
  });

  it("job B's undo does not delete job A's guardian, nor its own hand-edited guardian", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      await tx.execute(sql`update import_job set status = 'undone' where id = ${s2.jobId}`);
      await tx.execute(sql`delete from student where import_job_id in (${s1.jobId}, ${s2.jobId})`);
      return {
        a: await rows(tx, sql`delete from guardian where id = ${s1.guardianIds.a} returning 1`),
        own: await rows(tx, sql`delete from guardian where import_job_id = ${s2.jobId} returning id`),
      };
    });
    expect(r).toEqual({ a: [], own: [] });
  });

  it("a guardian that existed before the job is never deleted by the undo, even once unlinked", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      await tx.execute(sql`update import_job set status = 'undone' where id = ${s1.jobId}`);
      await tx.execute(sql`delete from student where import_job_id = ${s1.jobId} or id = ${pre.studentId}`);
      return {
        unlinked: await rows<{ u: boolean }>(tx, sql`select app_guardian_is_unlinked(${pre.guardianId}) as u`),
        deleted: await rows(tx, sql`delete from guardian where id = ${pre.guardianId} returning 1`),
        own: await deleteJobGuardians(tx, s1.jobId),
      };
    });
    expect(r.unlinked).toEqual([{ u: true }]);
    expect(r.deleted).toEqual([]);
    // Only "a": "b" is still linked to job B's student.
    expect(r.own.map((x) => x.id)).toEqual([s1.guardianIds.a]);
  });

  it("the accountant cannot use the exception (cannot undo, so no job is undone by its transaction)", async () => {
    const r = await inRolledBack(ctx("accountant"), async (tx) => {
      await tx.execute(sql`delete from student where import_job_id = ${s1.jobId}`);
      return deleteJobGuardians(tx, s1.jobId);
    });
    expect(r).toEqual([]);
  });

  it("a hand-edited imported enrolment is not deleted by a non-owner undo", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      await tx.execute(sql`update import_job set status = 'undone' where id = ${e2.jobId}`);
      return rows(tx, sql`delete from enrolment where import_job_id = ${e2.jobId} returning 1`);
    });
    expect(r).toEqual([]);
  });
});

/** The service's permission context for a signed-in staff member (the #33 service functions). */
const staff = (role: StaffRole): PermissionContext => ({ ...ctx(role), userId: userId(role), role });

// Migration 0018 (issue #33) added a restrictive write rule on student, guardian,
// student_guardian and consent_record (app_can_write_student_records: owner, branch_manager,
// sales) and the edit screens. The undo must still work for those three roles, and every edit
// made through the screens must make the record "used".
describe("with the 0018 student write rule and edit screens", () => {
  it("a branch manager undoes their branch's jobs: deletes students and guardians, clears fills, restores statuses", async () => {
    const bm = ctx("branch_manager");
    expect(bm.branchIds).toContain(B1);
    const hand = await withTenant(
      bm,
      async (tx) => {
        const [fill] = await rows<{ id: string }>(
          tx,
          sql`insert into student (tenant_id, branch_id, student_code, full_name)
              values (${A.id}, ${B1}, ${fakeCode()}, 'Học viên chi nhánh 1 (dữ liệu mẫu)') returning id`,
        );
        const [left] = await rows<{ id: string }>(
          tx,
          sql`insert into student (tenant_id, branch_id, student_code, full_name, status, leaving_reason, leaving_note)
              values (${A.id}, ${B1}, ${fakeCode()}, 'Học viên nghỉ chi nhánh 1 (dữ liệu mẫu)', 'left', 'moved', 'Chuyển nhà') returning id`,
        );
        return { fillId: fill.id, leftId: left.id };
      },
      app.db,
    );
    let sj: Awaited<ReturnType<typeof commitStudents>> | undefined;
    let ej: Awaited<ReturnType<typeof commitEnrolments>> | undefined;
    try {
      sj = await withTenant(
        bm,
        (tx) => commitStudents(tx, B1, { students: [{ newKey: "m" }], fills: [{ studentId: hand.fillId }] }, "branch_manager"),
        app.db,
      );
      ej = await withTenant(
        bm,
        (tx) => commitEnrolments(tx, B1, [{ studentId: hand.leftId, status: "active", priceVnd: 2_000_000 }], "branch_manager"),
        app.db,
      );
      const { jobId: sJob, guardianIds } = sj;
      const { jobId: eJob } = ej;
      const r = await inRolledBack(bm, async (tx) => {
        const students = await undo(tx, sJob);
        const enrolments = await undo(tx, eJob);
        return {
          students,
          enrolments,
          guardian: await exists(tx, "guardian", guardianIds.m),
          filled: await rows(tx, sql`select school from student where id = ${hand.fillId}`),
          left: await rows(tx, sql`select status, leaving_reason, leaving_note from student where id = ${hand.leftId}`),
        };
      });
      expect(r.students).toMatchObject({ used: [], job: 1, students: 1, guardians: 1, cleared: 1, rows: 2 });
      expect(r.enrolments).toMatchObject({ used: [], job: 1, enrolments: 1, restored: 1, rows: 1 });
      expect(r.guardian).toBe(false);
      expect(r.filled).toEqual([{ school: null }]);
      expect(r.left).toEqual([{ status: "left", leaving_reason: "moved", leaving_note: "Chuyển nhà" }]);
    } finally {
      await withTenant(
        ctx("owner"),
        async (tx) => {
          if (ej) await tx.execute(sql`delete from enrolment where import_job_id = ${ej.jobId}`);
          if (sj) await tx.execute(sql`delete from student where import_job_id = ${sj.jobId}`);
          await tx.execute(sql`delete from student where id in (${hand.fillId}, ${hand.leftId})`);
          for (const id of Object.values(sj?.guardianIds ?? {})) await tx.execute(sql`delete from guardian where id = ${id}`);
          for (const j of [sj, ej]) if (j) await tx.execute(sql`delete from import_job where id = ${j.jobId}`);
        },
        app.db,
      );
    }
  });

  const sorted = (xs: Used[]) => xs.map((x) => `${x.record_kind}:${x.record_id}:${x.student_id}:${x.reason}`).sort();
  const entry = (kind: string, id: string, studentId: string | null, reason: string) => `${kind}:${id}:${studentId}:${reason}`;

  it("a lead source changed on the edit screen makes the student edited", async () => {
    const st2 = s1.studentIds[2];
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const [s] = await rows<{ version: number; full_name: string; status: string; message_recipient: string }>(
        tx,
        sql`select version, full_name, status, message_recipient from student where id = ${st2}`,
      );
      const res = await updateStudent({ tx }, staff("sales"), {
        id: st2,
        version: s.version,
        fullName: s.full_name,
        dateOfBirth: "2000-01-01",
        school: "",
        grade: "",
        level: "",
        learningGoal: "",
        leadSource: "Giới thiệu",
        messageRecipient: s.message_recipient,
        phone: "",
        status: s.status,
      });
      expect(res.ok, JSON.stringify(res)).toBe(true);
      return usedRecords(tx, s1.jobId);
    });
    expect(sorted(r)).toEqual([entry("student", st2, st2, "edited")]);
  });

  it("unlinking a parent on the edit screen makes the student edited, though the link row is gone", async () => {
    // [3] is linked only to the guardian that existed before the job; [0] shares new guardian "a" with [1].
    const [st0, , , st3] = s1.studentIds;
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const a = await removeGuardian({ tx }, staff("sales"), { studentId: st3, guardianId: pre.guardianId });
      expect(a.ok, JSON.stringify(a)).toBe(true);
      const b = await removeGuardian({ tx }, staff("sales"), { studentId: st0, guardianId: s1.guardianIds.a });
      expect(b.ok, JSON.stringify(b)).toBe(true);
      return usedRecords(tx, s1.jobId);
    });
    expect(sorted(r)).toEqual([entry("student", st0, st0, "edited"), entry("student", st3, st3, "edited")].sort());
  });

  it("a parent edited or a consent recorded on the edit screens makes the record used", async () => {
    const [st0, st1, st2] = s1.studentIds;
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const [g] = await rows<{ version: number; full_name: string; phone: string }>(
        tx,
        sql`select version, full_name, phone from guardian where id = ${s1.guardianIds.a}`,
      );
      const edited = await updateGuardian({ tx }, staff("sales"), {
        studentId: st0,
        guardianId: s1.guardianIds.a,
        version: g.version,
        fullName: g.full_name,
        phone: g.phone,
        email: "sua-tay@example.com",
      });
      expect(edited.ok, JSON.stringify(edited)).toBe(true);
      const consent = await recordConsent({ tx, now: () => new Date("2026-12-07T03:00:00Z") }, staff("sales"), {
        studentId: st2,
        guardianId: s1.guardianIds.b,
        scopes: ["portal"],
        decision: "granted",
        date: "2026-12-01",
      });
      expect(consent.ok, JSON.stringify(consent)).toBe(true);
      return usedRecords(tx, s1.jobId);
    });
    // "b" is not deleted by the undo (job S2's student still links to it): only the student's consent counts.
    expect(sorted(r)).toEqual(
      [
        entry("guardian", s1.guardianIds.a, st0, "edited"),
        entry("guardian", s1.guardianIds.a, st1, "edited"),
        entry("student", st2, st2, "consent"),
      ].sort(),
    );
  });
});

// Review B1: a later job's commit and undo are not hand edits of an earlier job's records.
// Committed for real (branch 2, sales), each undo below in its own committed transaction:
// chainE: students job A creates S; enrolments job E enrols S (lead -> enrolled); E undone.
// chainB: students job A creates S; students job B fills S's empty school; B undone.
// chainEdit: like chainE, then S edited by hand in a later transaction.
// Review B2: a hand edit made BEFORE the later job, hidden from last_write_xact by that job's
// commit and undo:
// handE: A creates S; S edited by hand; E enrols S; E undone.
// handB: A creates S; S edited by hand; B fills S's empty school; B undone.
// unlinkE: A creates S0 and S1 sharing a new parent; S0 unlinked from it by hand; E enrols S0;
//          E undone (the parent stays linked to S1, so only the student shows the edit).
// fillFix: F fills a hand-entered student X's empty school; X's school corrected by hand; E
//          enrols X; E undone. Undoing F would clear the hand-corrected school.
// other: an unrelated students job, undone inside a rolled-back test transaction.
describe("undo after a later job's undo (undone_xact)", () => {
  type Chain = { a: Awaited<ReturnType<typeof commitStudents>>; laterJobId: string; studentId: string };
  let chainE: Chain;
  let chainB: Chain;
  let chainEdit: Chain;
  let handE: Chain;
  let handB: Chain;
  let unlinkE: Chain;
  let fillFix: Chain;
  let other: Awaited<ReturnType<typeof commitStudents>>;
  let fillFixStudent: string;
  const sales = () => ctx("sales");
  const sorted = (xs: Used[]) => xs.map((x) => `${x.record_kind}:${x.record_id}:${x.student_id}:${x.reason}`).sort();
  const entry = (kind: string, id: string, studentId: string | null, reason: string) => `${kind}:${id}:${studentId}:${reason}`;

  async function commitAndUndoLater(
    later: "enrolments" | "students",
    opts: { students?: GuardianRef[]; fillOf?: string; handEdit?: (studentId: string) => ReturnType<typeof sql> } = {},
  ): Promise<Chain> {
    const a = await withTenant(
      sales(),
      (tx) =>
        commitStudents(tx, B2, opts.fillOf ? { students: [], fills: [{ studentId: opts.fillOf }] } : { students: opts.students ?? [{ newKey: "u" }] }),
      app.db,
    );
    const studentId = opts.fillOf ?? a.studentIds[0];
    // A hand edit in its own transaction, after A's commit and before the later job.
    if (opts.handEdit) await withTenant(sales(), (tx) => tx.execute(opts.handEdit!(studentId)), app.db);
    const laterJobId = await withTenant(
      sales(),
      async (tx) =>
        later === "enrolments"
          ? (await commitEnrolments(tx, B2, [{ studentId, status: "active", priceVnd: null }])).jobId
          : (await commitStudents(tx, B2, { students: [], fills: [{ studentId }] })).jobId,
      app.db,
    );
    const undone = await withTenant(sales(), (tx) => undo(tx, laterJobId), app.db);
    expect(undone.used).toEqual([]);
    expect(undone.job).toBe(1);
    expect(later === "enrolments" ? undone.restored : undone.cleared).toBe(1);
    return { a, laterJobId, studentId };
  }

  beforeAll(async () => {
    chainE = await commitAndUndoLater("enrolments");
    chainB = await commitAndUndoLater("students");
    chainEdit = await commitAndUndoLater("enrolments");
    await withTenant(
      sales(),
      (tx) => tx.execute(sql`update student set lead_source = 'Sửa tay', version = version + 1 where id = ${chainEdit.studentId}`),
      app.db,
    );
    const leadSource = (id: string) => sql`update student set lead_source = 'Sửa tay', version = version + 1 where id = ${id}`;
    handE = await commitAndUndoLater("enrolments", { handEdit: leadSource });
    handB = await commitAndUndoLater("students", { handEdit: leadSource });
    unlinkE = await commitAndUndoLater("enrolments", {
      students: [{ newKey: "s" }, { newKey: "s" }],
      handEdit: (id) => sql`delete from student_guardian where student_id = ${id}`,
    });
    fillFixStudent = await withTenant(
      sales(),
      async (tx) =>
        (
          await rows<{ id: string }>(
            tx,
            sql`insert into student (tenant_id, branch_id, student_code, full_name)
                values (${A.id}, ${B2}, ${fakeCode()}, 'Học viên sửa trường (dữ liệu mẫu)') returning id`,
          )
        )[0].id,
      app.db,
    );
    fillFix = await commitAndUndoLater("enrolments", {
      fillOf: fillFixStudent,
      handEdit: (id) => sql`update student set school = 'Trường sửa tay', version = version + 1 where id = ${id}`,
    });
    other = await withTenant(sales(), (tx) => commitStudents(tx, B2, { students: [{ newKey: "o" }] }), app.db);
  });

  afterAll(async () => {
    if (!app) return;
    await withTenant(
      ctx("owner"),
      async (tx) => {
        const chains = [chainE, chainB, chainEdit, handE, handB, unlinkE, fillFix].filter(Boolean);
        const jobs = [...chains.flatMap((c) => [c.a.jobId, c.laterJobId]), other?.jobId].filter(Boolean);
        for (const j of jobs) await tx.execute(sql`delete from enrolment where import_job_id = ${j}`);
        for (const id of [...chains.flatMap((c) => c.a.studentIds), ...(other?.studentIds ?? []), fillFixStudent].filter(Boolean)) {
          await tx.execute(sql`delete from student where id = ${id}`);
        }
        for (const id of [...chains.flatMap((c) => Object.values(c.a.guardianIds)), ...Object.values(other?.guardianIds ?? {})]) {
          await tx.execute(sql`delete from guardian where id = ${id}`);
        }
        for (const j of jobs) await tx.execute(sql`delete from import_job where id = ${j}`);
      },
      app.db,
    );
  });

  it("the guard stamps undone_xact at the undo; the app cannot write it", async () => {
    const r = await inRolledBack(sales(), async (tx) => ({
      later: await rows<{ ok: boolean }>(
        tx,
        sql`select undone_xact is not null and undone_xact <> committed_xact as ok
              from import_job where id in (${chainE.laterJobId}, ${chainB.laterJobId})`,
      ),
      a: await rows<{ x: string | null }>(tx, sql`select undone_xact::text as x from import_job where id = ${chainE.a.jobId}`),
      inserted: await rows<{ x: string | null }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status, undone_xact)
            values (${A.id}, ${B2}, ${userId("sales")}, 'students', 'imports/undo.xlsx', 'undo.xlsx', '{a}', 1, 'validated', '1'::xid8)
            returning undone_xact::text as x`,
      ),
      undone: await rows<{ mine: boolean }>(
        tx,
        sql`update import_job set status = 'undone' where id = ${other.jobId}
            returning undone_xact = pg_current_xact_id() as mine`,
      ),
    }));
    // The app has no UPDATE grant on undone_xact (import_job UPDATE is column-level, 0016).
    for (const q of [
      sql`update import_job set undone_xact = '1'::xid8 where id = ${other.jobId}`,
      sql`update import_job set status = 'undone', undone_xact = '1'::xid8 where id = ${other.jobId}`,
    ]) {
      expect((await failsIn(sales(), q)).code).toBe("42501");
    }
    expect(r.later).toEqual([{ ok: true }, { ok: true }]);
    expect(r.a).toEqual([{ x: null }]);
    expect(r.inserted).toEqual([{ x: null }]);
    expect(r.undone).toEqual([{ mine: true }]);
  });

  it("students job A, enrolments job E, undo E, then undo A: succeeds", async () => {
    const r = await inRolledBack(sales(), (tx) => undo(tx, chainE.a.jobId));
    expect(r.used).toEqual([]);
    expect(r).toMatchObject({ job: 1, students: 1, guardians: 1 });
  });

  it("students job A, students job B fills, undo B, then undo A: succeeds", async () => {
    const r = await inRolledBack(sales(), (tx) => undo(tx, chainB.a.jobId));
    expect(r.used).toEqual([]);
    expect(r).toMatchObject({ job: 1, students: 1, guardians: 1 });
  });

  it("a hand edit after undo E still blocks undo A (committed earlier, or in the undo's own transaction)", async () => {
    const committed = await inRolledBack(sales(), (tx) => usedRecords(tx, chainEdit.a.jobId));
    expect(sorted(committed)).toEqual([entry("student", chainEdit.studentId, chainEdit.studentId, "edited")]);
    for (const c of [chainE, chainB]) {
      const same = await inRolledBack(sales(), async (tx) => {
        await tx.execute(sql`update student set lead_source = 'Sửa tay', version = version + 1 where id = ${c.studentId}`);
        return usedRecords(tx, c.a.jobId);
      });
      expect(sorted(same)).toEqual([entry("student", c.studentId, c.studentId, "edited")]);
    }
  });

  it("an undone job that never touched the student does not excuse a hand edit in its undo transaction", async () => {
    const r = await inRolledBack(sales(), async (tx) => {
      const undone = await undo(tx, other.jobId);
      expect(undone).toMatchObject({ used: [], job: 1 });
      await tx.execute(sql`update student set lead_source = 'Sửa tay', version = version + 1 where id = ${chainE.studentId}`);
      return usedRecords(tx, chainE.a.jobId);
    });
    expect(sorted(r)).toEqual([entry("student", chainE.studentId, chainE.studentId, "edited")]);
  });

  it("a hand edit before the later job, hidden under its commit and undo, still blocks undo A (review B2)", async () => {
    for (const c of [handE, handB, unlinkE]) {
      const r = await inRolledBack(sales(), (tx) => undo(tx, c.a.jobId));
      expect(sorted(r.used)).toEqual([entry("student", c.studentId, c.studentId, "edited")]);
      expect(r.job).toBeUndefined();
    }
  });

  it("a filled field corrected by hand before a later undone job blocks undoing the fill (review B2)", async () => {
    const r = await inRolledBack(sales(), async (tx) => ({
      undo: await undo(tx, fillFix.a.jobId),
      school: await rows<{ school: string | null }>(tx, sql`select school from student where id = ${fillFixStudent}`),
    }));
    expect(sorted(r.undo.used)).toEqual([entry("student", fillFixStudent, fillFixStudent, "edited")]);
    expect(r.school).toEqual([{ school: "Trường sửa tay" }]);
  });

  it("a commit and an undo record what they wrote over: the chain back to A's commit", async () => {
    const r = await inRolledBack(sales(), (tx) =>
      rows<{ commit_ok: boolean; undo_ok: boolean; student_ok: boolean }>(
        tx,
        sql`select r.commit_previous_student_xact = a.committed_xact as commit_ok,
                   r.undo_previous_student_xact = j.committed_xact as undo_ok,
                   s.last_write_xact = j.undone_xact and s.previous_write_xact = j.committed_xact as student_ok
              from import_row r
              join import_job j on j.id = r.import_job_id
              join import_job a on a.id = ${chainE.a.jobId}
              join student s on s.id = r.student_id
             where r.import_job_id = ${chainE.laterJobId}`,
      ),
    );
    expect(r).toEqual([{ commit_ok: true, undo_ok: true, student_ok: true }]);
    // With a hand edit before E, E's commit recorded the hand edit's stamp, not A's commit.
    const h = await inRolledBack(sales(), (tx) =>
      rows<{ commit_ok: boolean }>(
        tx,
        sql`select r.commit_previous_student_xact = a.committed_xact as commit_ok
              from import_row r join import_job a on a.id = ${handE.a.jobId}
             where r.import_job_id = ${handE.laterJobId}`,
      ),
    );
    expect(h).toEqual([{ commit_ok: false }]);
  });

  it("the app cannot forge the previous stamps (student and import_row)", async () => {
    const [aXact] = await inRolledBack(sales(), (tx) =>
      rows<{ x: string }>(tx, sql`select committed_xact::text as x from import_job where id = ${handE.a.jobId}`),
    );
    // student.previous_write_xact is the trigger's: what the statement says is replaced.
    const st = await inRolledBack(sales(), (tx) =>
      rows<{ ok: boolean }>(
        tx,
        sql`with old as (select last_write_xact from student where id = ${handE.studentId})
            update student s set previous_write_xact = ${aXact.x}::xid8, lead_source = 'Giả mạo'
              from old where s.id = ${handE.studentId}
            returning s.previous_write_xact = old.last_write_xact as ok`,
      ),
    );
    expect(st).toEqual([{ ok: true }]);
    const ins = await inRolledBack(sales(), (tx) =>
      rows<{ x: string | null }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name, previous_write_xact)
            values (${A.id}, ${B2}, ${fakeCode()}, 'Học viên giả mạo (dữ liệu mẫu)', ${aXact.x}::xid8)
            returning previous_write_xact::text as x`,
      ),
    );
    expect(ins).toEqual([{ x: null }]);
    // An undone job's rows are closed to later transactions (import_row_result_guard).
    for (const col of [sql`commit_previous_student_xact`, sql`undo_previous_student_xact`]) {
      const err = await failsIn(
        sales(),
        sql`update import_row set ${col} = ${aXact.x}::xid8 where import_job_id = ${handE.laterJobId}`,
      );
      expect(err.code).toBe("23514");
    }
    // Outside a commit or undo the values are kept (here NULL); in a commit they are what the
    // student really had before that transaction, whatever the statement says.
    const r = await inRolledBack(sales(), async (tx) => {
      const [job] = await rows<{ id: string }>(tx, newJob("sales", B2, "enrolments"));
      const [row] = await rows<{ c: string | null; u: string | null }>(
        tx,
        sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id,
                                    commit_previous_student_xact, undo_previous_student_xact)
            values (${A.id}, ${B2}, ${job.id}, 2, '{}', 'valid', 'create', ${handE.studentId}, ${aXact.x}::xid8, ${aXact.x}::xid8)
            returning commit_previous_student_xact::text as c, undo_previous_student_xact::text as u`,
      );
      const [updated] = await rows<{ c: string | null }>(
        tx,
        sql`update import_row set commit_previous_student_xact = ${aXact.x}::xid8
             where import_job_id = ${job.id} returning commit_previous_student_xact::text as c`,
      );
      await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
      const [before] = await rows<{ x: string }>(tx, sql`select last_write_xact::text as x from student where id = ${handE.studentId}`);
      await tx.execute(sql`update student set status = 'enrolled', version = version + 1 where id = ${handE.studentId}`);
      const [committed] = await rows<{ c: string | null; u: string | null }>(
        tx,
        sql`update import_row set status = 'imported', undo_data = '{"createdEnrolment": false}'::jsonb,
                   commit_previous_student_xact = ${aXact.x}::xid8, undo_previous_student_xact = ${aXact.x}::xid8
             where import_job_id = ${job.id}
            returning commit_previous_student_xact::text as c, undo_previous_student_xact::text as u`,
      );
      return { row, updated, committed, before: before.x };
    });
    expect(r.row).toEqual({ c: null, u: null });
    expect(r.updated).toEqual({ c: null });
    expect(r.committed).toEqual({ c: r.before, u: null });
    expect(r.before).not.toBe(aXact.x);
  });

  it("a family link cannot be moved to another student or parent (review N3), only its relationship and primary flag change", async () => {
    const [link] = await inRolledBack(ctx("owner"), (tx) =>
      rows<{ guardian_id: string }>(tx, sql`select guardian_id from student_guardian where student_id = ${chainE.studentId}`),
    );
    for (const set of [sql`student_id = ${chainB.studentId}`, sql`guardian_id = ${pre.guardianId}`]) {
      const err = await failsIn(
        sales(),
        sql`update student_guardian set ${set} where student_id = ${chainE.studentId} and guardian_id = ${link.guardian_id}`,
      );
      expect(err.code).toBe("42501");
    }
    const ok = await inRolledBack(sales(), (tx) =>
      rows(
        tx,
        sql`update student_guardian set relationship = 'mother', is_primary = true
            where student_id = ${chainE.studentId} and guardian_id = ${link.guardian_id} returning 1`,
      ),
    );
    expect(ok).toHaveLength(1);
  });
});
