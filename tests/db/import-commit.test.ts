// Import commit (issue #28, drizzle/0012_import_commit.sql): the commit flow under the existing
// policies, in ONE transaction as the branch-2 sales user; app_next_student_codes; the guards
// on student.import_job_id and on the import_row undo trail. Runs as the APP role against the
// seed (scripts/db/seed-data.mts): tenant A, branch 1 has the even students, branch 2 the odd
// ones; the seed sales user works at branch 2 only. Everything rolls back, except the
// validated test job (deleted in afterAll) and the counter moves of the concurrency test.
import { randomInt } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit/write";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;

function ctx(role: StaffRole, branchIds?: string[]): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return {
    tenantId: A.id,
    userId: u.id,
    role,
    branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : u.branchIds),
  };
}
const userId = (role: StaffRole) => A.users.find((x) => x.role === role)!.id;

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
/**
 * Runs the statements in order in one transaction and returns the first error. If none fails,
 * the transaction is still rolled back and the result is `{ message: "no error" }`.
 */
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

const nextCodes = async (tx: Db | Tx, n: number | null) =>
  (await rows<{ codes: string[] }>(tx, sql`select app_next_student_codes(${n}::int) as codes`))[0].codes;
const counter = async (tx: Tx) =>
  Number((await rows<{ n: string }>(tx, sql`select next_number::text as n from student_code_counter`))[0].n);
const code = (prefix: string, n: number) => `${prefix}${String(n).padStart(6, "0")}`;
const fakePhone = () => `09${String(randomInt(0, 1e8)).padStart(8, "0")}`;

// Seed facts the tests rely on.
const guardianIdsOf = (studentId: string) =>
  rec.studentGuardians.filter((l) => l.studentId === studentId).map((l) => l.guardianId);
const childrenOf = (guardianId: string) =>
  rec.studentGuardians.filter((l) => l.guardianId === guardianId).map((l) => rec.students.find((s) => s.id === l.studentId)!);
/** A guardian whose children are all at branch 1: invisible to the branch-2 sales user. */
const branchOneGuardian = rec.guardians.find((g) => childrenOf(g.id).every((s) => s.branchId === B1))!;
/** A branch-2 lead (no level) without a phone: "update existing" fills both. */
const fillTarget = rec.students.find((s) => s.branchId === B2 && s.level === null)!;
const seedJobId = rec.importJob.job.id; // committed at seeding, branch 1

let jobId: string; // validated job at branch 2, created by sales in its own transaction

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  expect(branchOneGuardian).toBeDefined();
  expect(fillTarget).toBeDefined();
  jobId = await withTenant(
    ctx("sales"),
    async (tx) => {
      const [j] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B2}, ${userId("sales")}, 'imports/test-commit.xlsx', 'test-commit.xlsx', '{a}', 5, 'validated')
            returning id`,
      );
      // Rows as the check leaves them: valid/error, the "update existing" target in student_id.
      await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id)
          values (${A.id}, ${B2}, ${j.id}, 2, '{}', 'valid', 'create', null),
                 (${A.id}, ${B2}, ${j.id}, 3, '{}', 'valid', 'create', null),
                 (${A.id}, ${B2}, ${j.id}, 4, '{}', 'valid', 'link', null),
                 (${A.id}, ${B2}, ${j.id}, 5, '{}', 'valid', 'fill', ${fillTarget.id}),
                 (${A.id}, ${B2}, ${j.id}, 6, '{}', 'error', 'skip', null)`);
      return j.id;
    },
    app.db,
  );
});

afterAll(async () => {
  if (jobId) {
    await withTenant(ctx("owner"), (tx) => tx.execute(sql`delete from import_job where id = ${jobId}`), app.db);
  }
  await app?.close();
});

describe("commit flow (issue #28) in one transaction as branch-2 sales", () => {
  it("commits the job, creates and links students and guardians, fills a student and records the trail", async () => {
    const sales = ctx("sales");
    expect(sales.branchIds).toEqual([B2]);
    const newPhone = fakePhone();
    const r = await inRolledBack(sales, async (tx) => {
      // a. Lock the job, then validated -> committed; the database stamps who and when.
      const [locked] = await rows<{ status: string }>(
        tx,
        sql`select status from import_job where id = ${jobId} for update`,
      );
      expect(locked.status).toBe("validated");
      const [committed] = await rows<{ committed_by: string; stamped: boolean }>(
        tx,
        sql`update import_job set status = 'committed' where id = ${jobId} and status = 'validated'
            returning committed_by, committed_at is not null as stamped`,
      );
      expect(committed).toEqual({ committed_by: userId("sales"), stamped: true });

      // c (lookup). The existing guardian of a branch-1-only family, found across branches.
      const matches = await rows<{ guardian_id: string }>(
        tx,
        sql`select guardian_id from app_import_match_students(array[${branchOneGuardian.phone}]::text[])`,
      );
      expect(matches.map((m) => m.guardian_id)).toContain(branchOneGuardian.id);
      expect(await rows(tx, sql`select 1 from guardian where id = ${branchOneGuardian.id}`)).toHaveLength(0);

      // Rows keeping their file code first, then generated codes (they skip codes used so far).
      const fileCode = `TEST-${randomInt(0, 1e9)}`;
      const generated = await nextCodes(tx, 2);
      expect(generated).toHaveLength(2);

      // b. New guardian (INSERT ... RETURNING before its first link), students, links.
      const [g] = await rows<{ id: string; phone: string }>(
        tx,
        sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh thử (mẫu)', ${newPhone})
            returning id, phone`,
      );
      expect(g.phone).toBe(newPhone);
      const students = await rows<{ id: string; student_code: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, import_job_id)
            values (${A.id}, ${B2}, ${fileCode}, 'enrolled', 'Học viên thử một (mẫu)', ${jobId}),
                   (${A.id}, ${B2}, ${generated[0]}, 'lead', 'Học viên thử hai (mẫu)', ${jobId}),
                   (${A.id}, ${B2}, ${generated[1]}, 'left', 'Học viên thử ba (mẫu)', ${jobId})
            returning id, student_code`,
      );
      const [s1, s2, s3] = students.map((s) => s.id);
      await tx.execute(sql`update student set leaving_reason = 'other' where id = ${s3}`);
      // Siblings s1 and s2 share the new guardian.
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
          values (${A.id}, ${s1}, ${g.id}, 'other', true), (${A.id}, ${s2}, ${g.id}, 'other', true)`);
      // c. A new student linked to the invisible branch-1 guardian; afterwards it is visible.
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
          values (${A.id}, ${s3}, ${branchOneGuardian.id}, 'other', true)`);
      const nowVisible = await rows(tx, sql`select 1 from guardian where id = ${branchOneGuardian.id}`);

      // d. Fill empty fields of an existing branch-2 student, with the optimistic version bump.
      const [before] = await rows<{ version: number }>(tx, sql`select version from student where id = ${fillTarget.id}`);
      const filled = await rows<{ version: number; import_job_id: string | null }>(
        tx,
        sql`update student set level = coalesce(level, 'A1'), phone = coalesce(phone, ${fakePhone()}),
                   version = version + 1
             where id = ${fillTarget.id} and version = ${before.version} and (level is null or phone is null)
            returning version, import_job_id`,
      );
      await writeAudit(tx, {
        action: "import.student_filled",
        entityType: "student",
        entityId: fillTarget.id,
        branchId: B2,
        metadata: { importJobId: jobId, fields: ["level", "phone"] },
      });

      // e. The undo trail on the job's rows, then the summary, job still committed.
      await tx.execute(sql`update import_row set status = 'imported', student_id = ${s1}, guardian_id = ${g.id},
          undo_data = ${JSON.stringify({ createdStudentId: s1, createdGuardianId: g.id })}::jsonb
          where import_job_id = ${jobId} and row_number = 2`);
      await tx.execute(sql`update import_row set status = 'imported', student_id = ${s2}, guardian_id = ${g.id},
          undo_data = ${JSON.stringify({ createdStudentId: s2 })}::jsonb
          where import_job_id = ${jobId} and row_number = 3`);
      await tx.execute(sql`update import_row set status = 'imported', student_id = ${s3}, guardian_id = ${branchOneGuardian.id},
          undo_data = ${JSON.stringify({ createdStudentId: s3 })}::jsonb
          where import_job_id = ${jobId} and row_number = 4`);
      await tx.execute(sql`update import_row set status = 'imported',
          undo_data = ${JSON.stringify({ filled: { level: null, phone: null } })}::jsonb
          where import_job_id = ${jobId} and row_number = 5`);
      await tx.execute(sql`update import_row set status = 'skipped' where import_job_id = ${jobId} and row_number = 6`);
      const summary = { created: 3, filled: 1, skipped: 1, familiesCreated: 1, familiesReused: 1, lookups: 2 };
      const [job] = await rows<{ status: string; summary: unknown }>(
        tx,
        sql`update import_job set summary = ${JSON.stringify(summary)}::jsonb where id = ${jobId}
            returning status, summary`,
      );
      await writeAudit(tx, { action: "import.committed", entityType: "import_job", entityId: jobId, branchId: B2, metadata: summary });

      const audit = await rows<{ action: string; data: unknown }>(
        tx,
        sql`select action, data from audit_log where action in ('import.committed', 'import.student_filled')
              and (entity_id = ${jobId} or entity_id = ${fillTarget.id}) order by id`,
      );
      const trail = await rows<{ row_number: number; status: string }>(
        tx,
        sql`select row_number, status from import_row where import_job_id = ${jobId} order by row_number`,
      );
      return { students, nowVisible: nowVisible.length, filled, before, job, audit, trail, summary };
    });

    expect(r.students).toHaveLength(3);
    expect(r.nowVisible).toBe(1);
    expect(r.filled).toEqual([{ version: r.before.version + 1, import_job_id: null }]);
    expect(r.job).toEqual({ status: "committed", summary: r.summary });
    expect(r.trail.map((t) => t.status)).toEqual(["imported", "imported", "imported", "imported", "skipped"]);
    expect(r.audit).toEqual([
      { action: "import.student_filled", data: { importJobId: jobId, fields: ["level", "phone"] } },
      { action: "import.committed", data: r.summary },
    ]);
  });

  it("a committed job is frozen afterwards: the next transaction cannot edit it or its rows", async () => {
    // Commit in one transaction (kept), then try to change it in the next; restore in finally.
    const sales = ctx("sales");
    let committedJob: string | undefined;
    try {
      committedJob = await withTenant(
        sales,
        async (tx) => {
          const [j] = await rows<{ id: string }>(
            tx,
            sql`insert into import_job (tenant_id, branch_id, created_by, file_key, file_name, headers, status)
                values (${A.id}, ${B2}, ${userId("sales")}, 'imports/frozen.xlsx', 'frozen.xlsx', '{a}', 'validated') returning id`,
          );
          await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data)
              values (${A.id}, ${B2}, ${j.id}, 2, '{}')`);
          return j.id;
        },
        app.db,
      );
      await withTenant(
        sales,
        async (tx) => {
          await tx.execute(sql`update import_job set status = 'committed' where id = ${committedJob}`);
          await tx.execute(sql`update import_row set status = 'imported', undo_data = '{}'::jsonb
              where import_job_id = ${committedJob}`);
        },
        app.db,
      );
      const frozen = /rows of a committed or undone import job change only in the transaction/;
      for (const q of [
        sql`update import_row set undo_data = '{"x":1}'::jsonb where import_job_id = ${committedJob}`,
        sql`update import_row set status = 'skipped' where import_job_id = ${committedJob}`,
        sql`delete from import_row where import_job_id = ${committedJob}`,
        sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data)
            values (${A.id}, ${B2}, ${committedJob}, 3, '{}')`,
      ]) {
        expect((await failsIn(sales, q)).message).toMatch(frozen);
      }
      expect(
        (await failsIn(sales, sql`update import_job set summary = '{}'::jsonb where id = ${committedJob}`)).message,
      ).toMatch(/a committed import job can only be undone/);
      // Undo (issue #31): set undone, then the rows may change in that transaction.
      const undone = await inRolledBack(sales, async (tx) => {
        await tx.execute(sql`update import_job set status = 'undone' where id = ${committedJob}`);
        return rows<{ status: string }>(
          tx,
          sql`update import_row set status = 'undone' where import_job_id = ${committedJob} returning status`,
        );
      });
      expect(undone).toEqual([{ status: "undone" }]);
    } finally {
      if (committedJob) {
        await withTenant(ctx("owner"), (tx) => tx.execute(sql`delete from import_job where id = ${committedJob}`), app.db);
      }
    }
  });
});

describe("student.import_job_id is set only by the import that creates the student", () => {
  const insertImported = (job: string, branch: string, c = `TEST-${randomInt(0, 1e9)}`) =>
    sql`insert into student (tenant_id, branch_id, student_code, full_name, import_job_id)
        values (${A.id}, ${branch}, ${c}, 'Học viên thử (mẫu)', ${job})`;
  const notByJob = /an imported student must be written by its import job/;

  it("refuses a job that is not committed by this transaction, or at another branch", async () => {
    // Validated, not committed.
    expect((await failsIn(ctx("sales"), insertImported(jobId, B2))).message).toMatch(notByJob);
    // Committed earlier (seed job, branch 1), even for the owner.
    expect((await failsIn(ctx("owner"), insertImported(seedJobId, B1))).message).toMatch(notByJob);
    // Committed by this transaction, but the student is at another branch than the job.
    expect(
      (
        await failsIn(
          ctx("owner"),
          sql`update import_job set status = 'committed' where id = ${jobId}`,
          insertImported(jobId, B1),
        )
      ).message,
    ).toMatch(notByJob);
  });

  it("never relabels an existing student, but allows clearing the label", async () => {
    const relabel = /a student is labelled with an import job only when that import creates it/;
    expect(
      (
        await failsIn(
          ctx("sales"),
          sql`update import_job set status = 'committed' where id = ${jobId}`,
          sql`update student set import_job_id = ${jobId} where id = ${fillTarget.id}`,
        )
      ).message,
    ).toMatch(relabel);
    const imported = rec.students.find((s) => s.importJobId === seedJobId)!;
    const cleared = await inRolledBack(ctx("owner"), (tx) =>
      rows(tx, sql`update student set import_job_id = null where id = ${imported.id} returning 1`),
    );
    expect(cleared).toHaveLength(1);
  });
});

describe("import_row results are written only by the commit", () => {
  const notYet = /import results are written only by the transaction that commits the job/;

  it("refuses results on a job that is not committed by this transaction; student_id stays writable", async () => {
    const sales = ctx("sales");
    const g = guardianIdsOf(fillTarget.id)[0];
    for (const set of [
      sql`status = 'imported'`,
      sql`guardian_id = ${g}`,
      sql`undo_data = '{}'::jsonb`,
    ]) {
      expect(
        (await failsIn(sales, sql`update import_row set ${set} where import_job_id = ${jobId} and row_number = 2`)).message,
      ).toMatch(notYet);
    }
    expect(
      (
        await failsIn(
          sales,
          sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status)
              values (${A.id}, ${B2}, ${jobId}, 99, '{}', 'imported')`,
        )
      ).message,
    ).toMatch(notYet);
    expect(
      (
        await failsIn(
          sales,
          sql`update import_job set status = 'committed' where id = ${jobId}`,
          sql`update import_row set status = 'undone' where import_job_id = ${jobId}`,
        )
      ).message,
    ).toMatch(/an import row is undone only with its job/);
    const ok = await inRolledBack(sales, (tx) =>
      rows(tx, sql`update import_row set student_id = ${fillTarget.id}, action = 'fill', status = 'valid'
                   where import_job_id = ${jobId} and row_number = 3 returning 1`),
    );
    expect(ok).toHaveLength(1);
  });

  it("rows of the seed job (committed earlier): frozen for every role, the owner included", async () => {
    const seedRow = rec.importJob.rows[0];
    const frozen = /rows of a committed or undone import job/;
    for (const c of [ctx("branch_manager", [B1]), ctx("owner")]) {
      expect((await failsIn(c, sql`update import_row set status = 'skipped' where id = ${seedRow.id}`)).message).toMatch(
        frozen,
      );
      // Clearing the undo links by hand (what ON DELETE SET NULL does) is refused too.
      for (const set of [
        sql`student_id = null, guardian_id = null`,
        sql`student_id = null`,
        sql`guardian_id = null`,
        sql`enrolment_id = null`,
      ]) {
        expect((await failsIn(c, sql`update import_row set ${set} where id = ${seedRow.id}`)).message).toMatch(frozen);
      }
      expect(
        (await failsIn(c, sql`update import_row set student_id = null, guardian_id = null where import_job_id = ${seedJobId}`))
          .message,
      ).toMatch(frozen);
      // Deleting single rows of a committed job directly is refused.
      expect((await failsIn(c, sql`delete from import_row where id = ${seedRow.id}`)).message).toMatch(frozen);
      expect((await failsIn(c, sql`delete from import_row where import_job_id = ${seedJobId}`)).message).toMatch(frozen);
      expect(
        (await failsIn(c, sql`update import_row set import_job_id = ${jobId} where id = ${seedRow.id}`)).message,
      ).toMatch(/an import row stays with its import job/);
    }
  });

  it("foreign-key actions still pass: ON DELETE SET NULL of a student or guardian, and the cascade from the job", async () => {
    // A job committed in its own transaction, with rows linked to records that nothing else
    // references (seed guardians carry append-only consent records, so they cannot go).
    const owner = ctx("owner");
    const made = await withTenant(
      owner,
      async (tx) => {
        const [j] = await rows<{ id: string }>(
          tx,
          sql`insert into import_job (tenant_id, branch_id, created_by, file_key, file_name, headers, total_rows, status)
              values (${A.id}, ${B1}, ${userId("owner")}, 'imports/test-fk.xlsx', 'test-fk.xlsx', '{a}', 2, 'validated')
              returning id`,
        );
        await tx.execute(sql`update import_job set status = 'committed' where id = ${j.id}`);
        const [g] = await rows<{ id: string }>(
          tx,
          sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh thử (mẫu)', ${fakePhone()}) returning id`,
        );
        const [st] = await rows<{ id: string }>(
          tx,
          sql`insert into student (tenant_id, branch_id, student_code, status, full_name, import_job_id)
              values (${A.id}, ${B1}, ${"FK-" + j.id.slice(0, 8)}, 'lead', 'Học viên thử (mẫu)', ${j.id}) returning id`,
        );
        const [r] = await rows<{ id: string }>(
          tx,
          sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id, guardian_id, undo_data)
              values (${A.id}, ${B1}, ${j.id}, 2, '{}', 'imported', 'create', ${st.id}, ${g.id}, '{}'::jsonb) returning id`,
        );
        return { jobId: j.id, guardianId: g.id, studentId: st.id, rowId: r.id };
      },
      app.db,
    );
    try {
      const links = (tx: Tx) =>
        rows(tx, sql`select student_id, guardian_id from import_row where id = ${made.rowId}`);
      // Clearing by hand is still refused in a later transaction...
      expect(
        (await failsIn(owner, sql`update import_row set guardian_id = null where id = ${made.rowId}`)).message,
      ).toMatch(/rows of a committed or undone import job/);
      // ...but deleting the record clears the link through the foreign key.
      const r = await inRolledBack(owner, async (tx) => {
        const g = await rows(tx, sql`delete from guardian where id = ${made.guardianId} returning 1`);
        const afterGuardian = await links(tx);
        const st = await rows(tx, sql`delete from student where id = ${made.studentId} returning 1`);
        const afterStudent = await links(tx);
        return { deleted: g.length + st.length, afterGuardian, afterStudent };
      });
      expect(r).toEqual({
        deleted: 2,
        afterGuardian: [{ student_id: made.studentId, guardian_id: null }],
        afterStudent: [{ student_id: null, guardian_id: null }],
      });
      // The owner deletes the committed job; its rows go with it (cascade).
      const j = await inRolledBack(owner, async (tx) => {
        const deleted = await rows(tx, sql`delete from import_job where id = ${made.jobId} returning 1`);
        const left = await rows<{ n: number }>(tx, sql`select count(*)::int as n from import_row where import_job_id = ${made.jobId}`);
        return { deleted: deleted.length, left: left[0].n };
      });
      expect(j).toEqual({ deleted: 1, left: 0 });
      // So does the seed's committed job.
      const seed = await inRolledBack(owner, async (tx) => {
        const deleted = await rows(tx, sql`delete from import_job where id = ${seedJobId} returning 1`);
        const left = await rows<{ n: number }>(tx, sql`select count(*)::int as n from import_row where import_job_id = ${seedJobId}`);
        return { deleted: deleted.length, left: left[0].n };
      });
      expect(seed).toEqual({ deleted: 1, left: 0 });
    } finally {
      await withTenant(
        owner,
        async (tx) => {
          await tx.execute(sql`delete from import_job where id = ${made.jobId}`);
          await tx.execute(sql`delete from student where id = ${made.studentId}`);
          await tx.execute(sql`delete from guardian where id = ${made.guardianId}`);
        },
        app.db,
      );
    }
  });
});

describe("app_next_student_codes", () => {
  it("returns fresh codes with the default prefix, skipping codes used at any branch, and restores the context", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const n = await counter(tx);
      // Codes n and n+2 are taken at branch 1 (e.g. kept from an imported file).
      await tx.execute(sql`insert into student (tenant_id, branch_id, student_code, full_name)
          values (${A.id}, ${B1}, ${code("HV", n)}, 'Học viên thử (mẫu)'), (${A.id}, ${B1}, ${code("HV", n + 2)}, 'Học viên thử (mẫu)')`);
      await setRequestContext(tx, ctx("sales")); // branch 2 only: cannot see those students
      const codes = await nextCodes(tx, 3);
      const after = await rows<{ b: string[] }>(tx, sql`select app_current_branch_ids()::text[] as b`);
      const more = await nextCodes(tx, 1);
      return { n, codes, more, branches: after[0].b, next: await counter(tx) };
    });
    expect(r.codes).toEqual([code("HV", r.n + 1), code("HV", r.n + 3), code("HV", r.n + 4)]);
    expect(r.more).toEqual([code("HV", r.n + 5)]);
    expect(r.branches).toEqual([B2]);
    expect(r.next).toBe(r.n + 6);
  });

  it("uses the tenant's prefix, and refuses a malformed one", async () => {
    const setPrefix = (v: unknown) =>
      sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'students.code_prefix', ${JSON.stringify(v)}::jsonb)
          on conflict (tenant_id, key) do update set value = excluded.value`;
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(setPrefix("MA-"));
      return { n: await counter(tx), codes: await nextCodes(tx, 2) };
    });
    expect(r.codes).toEqual([code("MA-", r.n), code("MA-", r.n + 1)]);
    for (const bad of [12, "", "has space", "x".repeat(11), "-lead"]) {
      const e = await failsIn(ctx("owner"), setPrefix(bad), sql`select app_next_student_codes(1)`);
      expect(e.code, JSON.stringify(bad)).toBe("22023");
    }
  });

  it("is for the owner, branch managers and sales only", async () => {
    for (const role of ["owner", "branch_manager", "sales"] as const) {
      expect(await inRolledBack(ctx(role), (tx) => nextCodes(tx, 1)), role).toHaveLength(1);
    }
    for (const role of ["accountant", "hr", "teacher"] as const) {
      expect((await failsIn(ctx(role), sql`select app_next_student_codes(1)`)).code, role).toBe("42501");
    }
    expect((await failsIn(anonymousContext(A.id), sql`select app_next_student_codes(1)`)).code).toBe("42501");
    const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
    expect((await failsIn(system, sql`select app_next_student_codes(1)`)).code).toBe("42501");
  });

  it("returns nothing without a tenant context or for a count below 1, and caps a call at 10000", async () => {
    expect(await nextCodes(app.db, 5)).toEqual([]);
    expect(await inRolledBack(ctx("sales"), (tx) => nextCodes(tx, 0))).toEqual([]);
    expect(await inRolledBack(ctx("sales"), (tx) => nextCodes(tx, null))).toEqual([]);
    expect((await failsIn(ctx("sales"), sql`select app_next_student_codes(10001)`)).code).toBe("54000");
    const big = await inRolledBack(ctx("sales"), (tx) => nextCodes(tx, 10000));
    expect(new Set(big).size).toBe(10000);
  });

  it("the app reads the counter but cannot write it", async () => {
    const e = await failsIn(ctx("owner"), sql`update student_code_counter set next_number = 1`);
    expect(e.message).toMatch(/permission denied/);
  });

  it("gives concurrent callers distinct codes: the second waits for the first", async () => {
    let releaseFirst!: () => void;
    const firstMayEnd = new Promise<void>((res) => (releaseFirst = res));
    let firstHasCodes!: () => void;
    const firstGotCodes = new Promise<void>((res) => (firstHasCodes = res));
    const first = withTenant(
      ctx("sales"),
      async (tx) => {
        const codes = await nextCodes(tx, 2);
        firstHasCodes();
        await firstMayEnd;
        return codes;
      },
      app.db,
    );
    await firstGotCodes;
    let secondDone = false;
    const second = withTenant(ctx("branch_manager"), (tx) => nextCodes(tx, 2), app.db).then((c) => {
      secondDone = true;
      return c;
    });
    await new Promise((res) => setTimeout(res, 300));
    expect(secondDone).toBe(false);
    releaseFirst();
    const [a, b] = await Promise.all([first, second]);
    expect(new Set([...a, ...b]).size).toBe(4);
  });
});
