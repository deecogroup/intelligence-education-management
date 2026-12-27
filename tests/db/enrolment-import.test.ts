// Enrolment import (issue #30, drizzle/0016_enrolment_import.sql): import_job.kind and
// import_mapping.kind, enrolment.end_date, enrolments without a price row ("unknown price"),
// the student status change, who may save an import, and the undo exception of the enrolment
// DELETE policy. Runs as the APP role against the seed (scripts/db/seed-data.mts): tenant A,
// the branch manager works at branch 1, sales at branch 2, accountant, HR and teacher at both;
// seed course [0] is offered at both branches. Every case rolls back, except the job committed
// in beforeAll for the undo cases (removed again by the owner in afterAll).
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { endEnrolment } from "./end-enrolment";
import { ROLLBACK_0173 } from "./rollback-0173";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const course = rec.courses.find((c) => c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const studentsAt = (b: string) => rec.students.filter((s) => s.branchId === b);
/** A branch-2 student who has left (leaving_reason set): enrolling clears the reason. */
const leftB2 = rec.students.find((s) => s.branchId === B2 && s.status === "left")!;
/** Leads with no enrolment, one per branch: matched existing students not created by any import. */
const leadB1 = rec.students.find((s) => s.branchId === B1 && s.status === "lead")!;
const leadB2 = rec.students.find((s) => s.branchId === B2 && s.status === "lead")!;

function ctx(role: StaffRole): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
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

const newJob = (role: StaffRole, branchId: string, status = "validated") =>
  sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
      values (${A.id}, ${branchId}, ${userId(role)}, 'enrolments', 'imports/enrolments.xlsx', 'enrolments.xlsx', '{a}', 2, ${status})
      returning id`;

type Line = { studentId: string; status: "active" | "finished"; priceVnd: number | null; endDate?: string | null };

/**
 * The commit of an enrolments job, in the caller's transaction, in the order of architecture.md
 * §4 ("Migrated: enrolment import"): job validated -> committed, enrolments (and a revision-1
 * price where the file has one), student status, import_row results, summary.
 */
async function commitEnrolments(tx: Tx, role: StaffRole, branchId: string, lines: Line[]) {
  const [job] = await rows<{ id: string }>(tx, newJob(role, branchId));
  for (const [i, l] of lines.entries()) {
    await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id)
        values (${A.id}, ${branchId}, ${job.id}, ${i + 2}, '{}', 'valid', 'create', ${l.studentId})`);
  }
  const [committed] = await rows<{ committed_by: string }>(
    tx,
    sql`update import_job set status = 'committed' where id = ${job.id} and status = 'validated' returning committed_by`,
  );
  const enrolmentIds: string[] = [];
  for (const [i, l] of lines.entries()) {
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, status, source, import_job_id)
          values (${A.id}, ${branchId}, ${l.studentId}, ${course.id}, '2025-01-06', ${l.endDate ?? null}, ${l.status}, 'import', ${job.id})
          returning id`,
    );
    enrolmentIds.push(e.id);
    if (l.priceVnd !== null) {
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, agreed_price_vnd, created_by)
          values (${A.id}, ${branchId}, ${e.id}, ${l.priceVnd}, ${userId(role)})`);
    }
    const before = await rows<{ status: string; leaving_reason: string | null }>(
      tx,
      sql`select status, leaving_reason from student where id = ${l.studentId}`,
    );
    if (l.status === "active" && before[0].status !== "enrolled") {
      const n = await rows(
        tx,
        sql`update student set status = 'enrolled', leaving_reason = null, leaving_note = null, version = version + 1
            where id = ${l.studentId} returning 1`,
      );
      expect(n, "student status updated").toHaveLength(1);
    }
    await tx.execute(sql`update import_row
        set status = 'imported', enrolment_id = ${e.id},
            undo_data = ${JSON.stringify({ created: ["enrolment"], studentStatus: before[0] })}::jsonb
        where import_job_id = ${job.id} and row_number = ${i + 2}`);
  }
  await tx.execute(sql`update import_job set summary = '{"enrolmentsCreated": 1}'::jsonb where id = ${job.id}`);
  return { jobId: job.id, enrolmentIds, committedBy: committed.committed_by };
}

// Committed for real in beforeAll by branch-2 sales: [0] no price, [1] revision 1 written by the
// commit, [2] no price, then a first price added by sales in a later transaction, [3] revision 1
// by the commit plus a revision 2 by the owner in a later transaction.
let undoJob: { jobId: string; enrolmentIds: string[] };
const b2 = () => studentsAt(B2);

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  expect(course).toBeDefined();
  expect(leftB2?.leavingReason).toBeTruthy();
  expect(leadB1).toBeDefined();
  expect(leadB2).toBeDefined();
  expect(b2().length).toBeGreaterThanOrEqual(4);
  undoJob = await withTenant(
    ctx("sales"),
    (tx) =>
      commitEnrolments(
        tx,
        "sales",
        B2,
        // finished history only: no student status changes outside this file's rollbacks
        [0, 1, 2, 3].map((i) => ({ studentId: b2()[i].id, status: "finished" as const, priceVnd: i % 2 ? 4_500_000 : null })),
      ),
    app.db,
  );
  const [, , later, revised] = undoJob.enrolmentIds;
  // Later transactions: their price rows carry their own transaction, not the commit's.
  await withTenant(
    ctx("sales"),
    (tx) =>
      tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by)
          values (${A.id}, ${B2}, ${later}, 1, 3000000, ${userId("sales")})`),
    app.db,
  );
  await withTenant(
    ctx("owner"),
    (tx) =>
      tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by)
          values (${A.id}, ${B2}, ${revised}, 2, 4000000, ${userId("owner")})`),
    app.db,
  );
});

afterAll(async () => {
  if (undoJob) {
    await withTenant(
      ctx("owner"),
      async (tx) => {
        await tx.execute(sql`delete from enrolment where import_job_id = ${undoJob.jobId}`);
        await tx.execute(sql`delete from import_job where id = ${undoJob.jobId}`);
      },
      app.db,
    );
  }
  await app?.close();
});

describe("import kind (import_job.kind, import_mapping.kind)", () => {
  it("defaults to students, accepts enrolments, refuses anything else", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const [d] = await rows<{ kind: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, file_key, file_name, headers)
            values (${A.id}, ${B2}, ${userId("sales")}, 'k', 'k.xlsx', '{a}') returning kind`,
      );
      const [e] = await rows<{ kind: string }>(tx, sql`${newJob("sales", B2, "mapping")}`);
      return { d: d.kind, e };
    });
    expect(r.d).toBe("students");
    expect(r.e).toBeDefined();
    const bad = await failsIn(
      ctx("sales"),
      sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers)
          values (${A.id}, ${B2}, ${userId("sales")}, 'refunds', 'k', 'k.xlsx', '{a}')`,
    );
    expect(bad.code).toBe("23514");
  });

  it("is not updatable by the app, nor are the columns the status guard stamps", async () => {
    for (const col of ["kind", "committed_at", "committed_by", "committed_xact", "undone_at", "undone_by", "last_write_xact"]) {
      const value = col === "kind" ? sql`'students'` : col.endsWith("_by") ? sql`${userId("owner")}::uuid` : col.endsWith("_xact") ? sql`null` : sql`now()`;
      const e = await failsIn(
        ctx("owner"),
        sql`update import_job set ${sql.identifier(col)} = ${value} where id = ${undoJob.jobId}`,
      );
      expect(e.code, col).toBe("42501");
      expect(e.message, col).toMatch(/permission denied/);
    }
    // A job still being prepared keeps its other columns editable (mapping, status, summary).
    const ok = await inRolledBack(ctx("sales"), async (tx) => {
      const [j] = await rows<{ id: string }>(tx, newJob("sales", B2, "mapping"));
      return rows(tx, sql`update import_job set mapping = '{}'::jsonb, status = 'validated', summary = null where id = ${j.id} returning kind`);
    });
    expect(ok).toEqual([{ kind: "enrolments" }]);
  });

  it("clears the stamped columns the app sends on INSERT; the guard stamps a committed job", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const forged = (status: string) =>
        rows<Record<string, unknown>>(
          tx,
          sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, status,
                                      committed_at, committed_by, committed_xact, undone_at, undone_by)
              values (${A.id}, ${B2}, ${userId("sales")}, 'enrolments', 'k', 'k.xlsx', '{a}', ${status},
                      '2000-01-01', ${userId("owner")}, '1'::xid8, '2000-01-02', ${userId("owner")})
              returning committed_at, committed_by, committed_xact is not null as has_xact,
                        committed_xact = pg_current_xact_id() as own_xact, committed_at = now() as now_at,
                        undone_at, undone_by`,
        );
      return { mapping: (await forged("mapping"))[0], committed: (await forged("committed"))[0] };
    });
    expect(r.mapping).toEqual({
      committed_at: null, committed_by: null, has_xact: false, own_xact: null, now_at: null, undone_at: null, undone_by: null,
    });
    expect(r.committed).toEqual({
      committed_at: expect.anything(), committed_by: userId("sales"), has_xact: true, own_xact: true, now_at: true,
      undone_at: null, undone_by: null,
    });
  });

  it("saves the same headings once per kind and branch", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      for (const kind of ["students", "enrolments"]) {
        await tx.execute(sql`insert into import_mapping (tenant_id, branch_id, kind, header_signature, headers, mapping, updated_by)
            values (${A.id}, ${B2}, ${kind}, 'sig-0016', '{a}', '{}'::jsonb, ${userId("sales")})`);
      }
      await tx.execute(sql`insert into import_mapping (tenant_id, branch_id, kind, header_signature, headers, mapping, updated_by)
          values (${A.id}, ${B2}, 'enrolments', 'sig-0016', '{a}', '{"x":1}'::jsonb, ${userId("sales")})
          on conflict (tenant_id, branch_id, kind, header_signature) do update set mapping = excluded.mapping`);
      return rows<{ kind: string; mapping: unknown }>(
        tx,
        sql`select kind, mapping from import_mapping where header_signature = 'sig-0016' order by kind`,
      );
    });
    expect(r).toEqual([
      { kind: "enrolments", mapping: { x: 1 } },
      { kind: "students", mapping: {} },
    ]);
    const bad = await failsIn(
      ctx("sales"),
      sql`insert into import_mapping (tenant_id, branch_id, kind, header_signature, headers, mapping, updated_by)
          values (${A.id}, ${B2}, 'refunds', 'sig-0016', '{a}', '{}'::jsonb, ${userId("sales")})`,
    );
    expect(bad.code).toBe("23514");
  });
});

describe("enrolment.end_date", () => {
  const manual = (end: string | null) =>
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date)
        values (${A.id}, ${B2}, ${leadB2.id}, ${course.id}, '2025-03-01', ${end}) returning id`;

  it("is optional, may equal the start date, and is never before it (on insert, and when it is ended)", async () => {
    const r = await inRolledBack(ctx("sales"), async (tx) => {
      const [open] = await rows<{ id: string }>(tx, manual(null));
      const [same] = await rows<{ id: string }>(tx, manual("2025-03-01"));
      await tx.execute(endEnrolment(open.id, "finished", "2025-06-30"));
      const upd = await rows(tx, sql`select end_date::text from enrolment where id = ${open.id}`);
      return { same, upd };
    });
    expect(r.same).toBeDefined();
    expect(r.upd).toEqual([{ end_date: "2025-06-30" }]);
    expect((await failsIn(ctx("sales"), manual("2025-02-28"))).code).toBe("23514");
    const e = await failsIn(ctx("sales"), sql`select app_enrolment_end_manual(id, 'finished', start_date - 1) from enrolment where branch_id = ${B2}`);
    expect(e.code).toBe("23514");
    expect(e.message).toMatch(/enrolment_end_date_check/);
  });
});

describe("commit of an enrolments job", () => {
  it.each([
    ["owner", B1, leadB1],
    ["branch_manager", B1, leadB1],
    ["sales", B2, leadB2],
  ] as const)("works as %s: enrolments with and without a price, a lead becomes enrolled", async (role, branchId, lead) => {
    const others = studentsAt(branchId).filter((s) => s.id !== lead.id);
    const r = await inRolledBack(ctx(role), async (tx) => {
      const c = await commitEnrolments(tx, role, branchId, [
        { studentId: lead.id, status: "active", priceVnd: null, endDate: null },
        { studentId: others[0].id, status: "finished", priceVnd: 4_500_000, endDate: "2025-06-30" },
      ]);
      return {
        ...c,
        student: await rows(tx, sql`select status from student where id = ${lead.id}`),
        enrolments: await rows(
          tx,
          sql`select e.status, e.source, e.end_date::text, (select count(*)::int from enrolment_price p where p.enrolment_id = e.id) as prices
              from enrolment e where e.import_job_id = ${c.jobId} order by e.end_date nulls first`,
        ),
        rows: await rows(tx, sql`select status from import_row where import_job_id = ${c.jobId} order by row_number`),
      };
    });
    expect(r.committedBy).toBe(userId(role));
    expect(r.student).toEqual([{ status: "enrolled" }]);
    expect(r.enrolments).toEqual([
      { status: "active", source: "import", end_date: null, prices: 0 },
      { status: "finished", source: "import", end_date: "2025-06-30", prices: 1 },
    ]);
    expect(r.rows).toEqual([{ status: "imported" }, { status: "imported" }]);
  });

  it("re-enrols a student who had left (the leaving reason is cleared with the status)", async () => {
    // leftB2's active seed enrolment has overdue tuition: a salesperson's import of them is refused
    // (enrolment_overdue_guard, 0056, defaults row 143), so the owner imports here.
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await commitEnrolments(tx, "owner", B2, [{ studentId: leftB2.id, status: "active", priceVnd: 1 }]);
      return rows(tx, sql`select status, leaving_reason from student where id = ${leftB2.id}`);
    });
    expect(r).toEqual([{ status: "enrolled", leaving_reason: null }]);
    // Keeping the reason is refused by student_leaving_reason_check.
    const e = await failsIn(ctx("sales"), sql`update student set status = 'enrolled' where id = ${leftB2.id}`);
    expect(e.code).toBe("23514");
  });

  it("refuses the accountant: a job cannot be saved by them (42501), so nothing is labelled imported", async () => {
    const acc = ctx("accountant");
    const viaUpdate = await failsIn(acc, newJob("accountant", B2), sql`update import_job set status = 'committed' where kind = 'enrolments' and status = 'validated'`);
    expect(viaUpdate.code).toBe("42501");
    expect(viaUpdate.message).toMatch(/only the owner, a branch manager or sales may save an import/);
    const viaInsert = await failsIn(acc, newJob("accountant", B2, "committed"));
    expect(viaInsert.code).toBe("42501");
    // The accountant inserts no enrolment at all since 0021 (enrolment_records_insert), so an
    // imported label is refused by row security before enrolment_import_job_guard runs.
    const label = await failsIn(
      acc,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, import_job_id)
          values (${A.id}, ${B2}, ${leadB2.id}, ${course.id}, '2025-01-06', 'import', ${undoJob.jobId})`,
    );
    expect(label.code).toBe("42501");
    expect(label.message).toMatch(/enrolment_records_insert/);
  });

  it.each(["hr", "teacher"] as const)("refuses %s: no import job, no enrolment, no price", async (role) => {
    const c = ctx(role);
    expect((await failsIn(c, newJob(role, B2))).message).toMatch(/row-level security/);
    const e = await failsIn(
      c,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, import_job_id)
          values (${A.id}, ${B2}, ${leadB2.id}, ${course.id}, '2025-01-06', 'import', ${undoJob.jobId})`,
    );
    expect(e.message).toMatch(/row-level security/);
    const p = await failsIn(
      c,
      sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, agreed_price_vnd)
          values (${A.id}, ${B2}, ${undoJob.enrolmentIds[0]}, 1)`,
    );
    expect(p.message).toMatch(/row-level security/);
  });

  it("cannot enrol or change a student of a branch outside the job's branch", async () => {
    // Branch-2 sales, own job at branch 2, student of branch 1: invisible, refused either way.
    const sales = ctx("sales");
    const asB2 = await failsIn(
      sales,
      sql`select 1`,
      sql`${newJob("sales", B2)}`,
      sql`update import_job set status = 'committed' where kind = 'enrolments' and status = 'validated'`,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, import_job_id)
          select ${A.id}, ${B2}, ${leadB1.id}, ${course.id}, '2025-01-06', 'import', id from import_job
           where kind = 'enrolments' and status = 'committed' and created_by = ${userId("sales")} and summary is null
           order by created_at desc limit 1`,
    );
    expect(asB2.message).toMatch(/an enrolment must be at the student's branch/);
    const statusB1 = await inRolledBack(sales, (tx) =>
      rows(tx, sql`update student set status = 'enrolled' where id = ${leadB1.id} returning 1`),
    );
    expect(statusB1).toEqual([]);
    // The owner sees both branches, but a branch-1 job writes branch-1 enrolments of branch-1
    // students only.
    const owner = ctx("owner");
    for (const enrolmentBranch of [B1, B2]) {
      const e = await failsIn(
        owner,
        sql`${newJob("owner", B1)}`,
        sql`update import_job set status = 'committed' where kind = 'enrolments' and status = 'validated' and branch_id = ${B1}`,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, import_job_id)
            select ${A.id}, ${enrolmentBranch}, ${leadB2.id}, ${course.id}, '2025-01-06', 'import', id from import_job
             where kind = 'enrolments' and status = 'committed' and branch_id = ${B1} and summary is null
             order by created_at desc limit 1`,
      );
      expect(e.message, enrolmentBranch).toMatch(
        enrolmentBranch === B1 ? /an enrolment must be at the student's branch/ : /an imported enrolment must be written by its import job/,
      );
    }
  });

  it("lets a later first price be revision 1 for a tuition writer, and revision 2 only for the owner", async () => {
    const [noPrice] = undoJob.enrolmentIds;
    for (const role of ["branch_manager", "sales"] as const) {
      // branch manager: branch 1 only, so the branch-2 enrolment is out of reach (RLS)
      const r = role === "sales"
        ? await inRolledBack(ctx(role), (tx) =>
            rows(tx, sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by)
                values (${A.id}, ${B2}, ${noPrice}, 1, 2000000, ${userId(role)}) returning revision`))
        : await failsIn(ctx(role), sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, agreed_price_vnd)
                values (${A.id}, ${B2}, ${noPrice}, 2000000)`);
      if (role === "sales") expect(r).toEqual([{ revision: 1 }]);
      else expect((r as { message: string }).message).toMatch(/row-level security/);
    }
    const e = await failsIn(
      ctx("sales"),
      sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd)
          values (${A.id}, ${B2}, ${undoJob.enrolmentIds[1]}, 2, 1)`,
    );
    expect(e.code).toBe("42501");
  });
});

describe("undo of an enrolments job (DELETE policy exception)", () => {
  const undo = (role: StaffRole) =>
    inRolledBack(ctx(role), async (tx) => {
      await tx.execute(sql`update import_job set status = 'undone' where id = ${undoJob.jobId}`);
      const deleted = await rows<{ id: string }>(tx, sql`delete from enrolment where import_job_id = ${undoJob.jobId} returning id`);
      const undoneRows = await rows(tx, sql`update import_row set status = 'undone' where import_job_id = ${undoJob.jobId} returning 1`);
      return { deleted: deleted.map((d) => d.id).sort(), undoneRows: undoneRows.length };
    });

  it("deletes enrolments without a price and with only the commit's revision 1; keeps hand-priced ones", async () => {
    const [noPrice, rev1, laterFirstPrice, rev2] = undoJob.enrolmentIds;
    const r = await undo("sales");
    expect(r.deleted).toEqual([noPrice, rev1].sort());
    expect(r.deleted).not.toContain(laterFirstPrice);
    expect(r.deleted).not.toContain(rev2);
    expect(r.undoneRows).toBe(4);
  });

  it("deletes nothing outside the undo transaction, nor for roles that cannot undo", async () => {
    const plain = await inRolledBack(ctx("sales"), (tx) =>
      rows(tx, sql`delete from enrolment where import_job_id = ${undoJob.jobId} returning id`),
    );
    expect(plain).toEqual([]);
    const acc = await failsIn(ctx("accountant"), sql`update import_job set status = 'undone' where id = ${undoJob.jobId}`);
    expect(acc.code).toBe("42501");
    // Branch 1 only: the branch-2 job is invisible, so nothing is undone or deleted.
    const bm = await inRolledBack(ctx("branch_manager"), async (tx) => ({
      job: await rows(tx, sql`update import_job set status = 'undone' where id = ${undoJob.jobId} returning 1`),
      del: await rows(tx, sql`delete from enrolment where import_job_id = ${undoJob.jobId} returning 1`),
    }));
    expect(bm).toEqual({ job: [], del: [] });
  });

  it("the owner may still delete every enrolment of the job", async () => {
    const r = await undo("owner");
    expect(r.deleted).toEqual([...undoJob.enrolmentIds].sort());
  });
});

describe("undo exception cannot be forged (enrolment_price stamps)", () => {
  it("ignores created_at and last_write_xact sent by the app on a price row", async () => {
    const r = await inRolledBack(ctx("sales"), (tx) =>
      rows(
        tx,
        sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by, created_at, last_write_xact)
            values (${A.id}, ${B2}, ${undoJob.enrolmentIds[0]}, 1, 2000000, ${userId("sales")}, '2000-01-01',
                    (select committed_xact from import_job where id = ${undoJob.jobId}))
            returning created_at = now() as now_at, last_write_xact = pg_current_xact_id() as own_xact`,
      ),
    );
    expect(r).toEqual([{ now_at: true, own_xact: true }]);
  });

  it("enrolment_price_stamp pins its search_path, so nothing on the path can shadow now() or pg_current_xact_id()", async () => {
    const r = await rows<{ secdef: boolean; config: string[] | null }>(
      app.db,
      sql`select prosecdef as secdef, proconfig as config from pg_proc where proname = 'enrolment_price_stamp'`,
    );
    expect(r).toEqual([{ secdef: false, config: ["search_path=pg_catalog, pg_temp"] }]);
  });

  it("keeps price-less imports that got a hand price later: backdated, or from a transaction begun before the commit", async () => {
    const sales = ctx("sales");
    // Finished history only (no student status change), on students the fixture job also uses.
    const lines = [0, 1, 2].map((i) => ({ studentId: b2()[i].id, status: "finished" as const, priceVnd: null }));
    // A tuition writer's transaction that began before the commit and adds the first price after
    // the commit became visible: its now() (and so created_at) is earlier than committed_at.
    let enrolmentForEarly = "";
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let markStarted!: () => void;
    const started = new Promise<void>((r) => (markStarted = r));
    const early = withTenant(
      sales,
      async (tx) => {
        await tx.execute(sql`select now()`);
        markStarted();
        await gate;
        return rows<{ created_at: string }>(
          tx,
          sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by)
              values (${A.id}, ${B2}, ${enrolmentForEarly}, 1, 3000000, ${userId("sales")}) returning created_at::text`,
        );
      },
      app.db,
    );
    await started;
    let job: { jobId: string; enrolmentIds: string[] } | undefined;
    try {
      job = await withTenant(sales, (tx) => commitEnrolments(tx, "sales", B2, lines), app.db);
      const [backdated, begunEarly, untouched] = job.enrolmentIds;
      enrolmentForEarly = begunEarly;
      release();
      const [{ created_at: earlyAt }] = await early;
      // Backdated by hand, in a later transaction, trying to pass for the commit's own row.
      await withTenant(
        sales,
        (tx) =>
          tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by, created_at)
              values (${A.id}, ${B2}, ${backdated}, 1, 3000000, ${userId("sales")}, '2000-01-01')`),
        app.db,
      );
      const [{ before }] = await withTenant(
        sales,
        (tx) =>
          rows<{ before: boolean }>(
            tx,
            sql`select ${earlyAt}::timestamptz < committed_at as before from import_job where id = ${job!.jobId}`,
          ),
        app.db,
      );
      expect(before, "the early transaction's price is dated before the commit").toBe(true);

      const r = await inRolledBack(sales, async (tx) => {
        await tx.execute(sql`update import_job set status = 'undone' where id = ${job!.jobId}`);
        return rows<{ id: string }>(tx, sql`delete from enrolment where import_job_id = ${job!.jobId} returning id`);
      });
      expect(r.map((d) => d.id)).toEqual([untouched]);
      // The owner may still delete them all.
      const o = await inRolledBack(ctx("owner"), async (tx) => {
        await tx.execute(sql`update import_job set status = 'undone' where id = ${job!.jobId}`);
        return rows<{ id: string }>(tx, sql`delete from enrolment where import_job_id = ${job!.jobId} returning id`);
      });
      expect(o.map((d) => d.id).sort()).toEqual([...job.enrolmentIds].sort());
    } finally {
      release();
      await early.catch(() => undefined);
      if (job) {
        const jobId = job.jobId;
        await withTenant(
          ctx("owner"),
          async (tx) => {
            await tx.execute(sql`delete from enrolment where import_job_id = ${jobId}`);
            await tx.execute(sql`delete from import_job where id = ${jobId}`);
          },
          app.db,
        );
      }
    }
  });
});

describe("rollback of 0016 (drizzle/down/0016_enrolment_import.sql)", () => {
  const downSql = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/down/0016_enrolment_import.sql"), "utf8");
  // 0048 (payment imports) has policies on import_job.kind and committed_xact, which 0016's down
  // drops: roll it back first, as `pnpm db:rollback` would (newest first). 0173 (#177) puts policies on
  // import_job.kind too, so it goes before 0048.
  const down0048 = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/down/0048_payment_import.sql"), "utf8");

  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }

  it("refuses while an enrolments job exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      // The down also refuses on import.student_enrolled entries (and fails the restored CHECK on
      // newer actions) that other files may have committed: remove them so the job check is what refuses.
      await dropAuditRowsOutside(tx, downSql);
      // Own the enrolments job instead of relying on a committed one (other files may have cleaned it up).
      await tx.unsafe("ALTER TABLE import_job NO FORCE ROW LEVEL SECURITY");
      await tx`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
               values (${A.id}, ${B2}, ${userId("sales")}, 'enrolments', 'imports/enrolments.xlsx', 'enrolments.xlsx', '{a}', 2, 'validated')`;
      await tx.unsafe("ALTER TABLE import_job FORCE ROW LEVEL SECURITY");
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/enrolment import jobs or saved mappings exist/);
  });

  it("restores the pre-0016 mapping key, grants and 0014 action list, and drops the stamps, once the enrolment imports are gone", async () => {
    const r = await ownerRolledBack(async (tx) => {
      // down0048 refuses while payment imports exist (other files may have left some).
      await tx.unsafe(`ALTER TABLE payment NO FORCE ROW LEVEL SECURITY; ALTER TABLE payment DISABLE TRIGGER payment_guard;
        ALTER TABLE import_job NO FORCE ROW LEVEL SECURITY; ALTER TABLE import_mapping NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE import_job DISABLE TRIGGER USER; ALTER TABLE import_row DISABLE TRIGGER USER;
        DELETE FROM payment WHERE import_job_id IS NOT NULL;
        DELETE FROM import_job WHERE kind = 'payments';
        DELETE FROM import_mapping WHERE kind = 'payments';
        ALTER TABLE payment ENABLE TRIGGER payment_guard; ALTER TABLE payment FORCE ROW LEVEL SECURITY;
        ALTER TABLE import_job ENABLE TRIGGER USER; ALTER TABLE import_row ENABLE TRIGGER USER;`);
      await tx.unsafe(`ALTER TABLE import_job NO FORCE ROW LEVEL SECURITY; ALTER TABLE enrolment NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE enrolment_price NO FORCE ROW LEVEL SECURITY; ALTER TABLE import_mapping NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
        DELETE FROM audit_log; -- also later migrations' actions committed by other test files
        DELETE FROM enrolment WHERE import_job_id IN (SELECT id FROM import_job WHERE kind = 'enrolments');
        DELETE FROM import_job WHERE kind = 'enrolments';
        DELETE FROM import_mapping WHERE kind = 'enrolments';
        UPDATE enrolment SET end_date = NULL WHERE end_date IS NOT NULL;`);
      await tx.unsafe(ROLLBACK_0173);
      await tx.unsafe(down0048);
      await tx.unsafe(downSql);
      const [pk] = await tx<{ def: string }[]>`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'import_mapping_pkey'`;
      const [chk] = await tx<{ def: string }[]>`select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = 'public.audit_log'::regclass and conname = 'audit_log_action_check'`;
      const grants = await tx<{ privilege_type: string }[]>`select privilege_type from information_schema.role_table_grants
        where grantee = 'iem_app' and table_name = 'import_job' order by 1`;
      const cols = await tx<{ n: number }[]>`select count(*)::int as n from information_schema.columns
        where table_name in ('import_job', 'import_mapping', 'enrolment') and column_name in ('kind', 'end_date')`;
      const stamps = await tx<{ table_name: string; column_name: string }[]>`select table_name, column_name
        from information_schema.columns
        where (table_name = 'import_job' and column_name = 'committed_xact')
           or (table_name = 'enrolment_price' and column_name = 'last_write_xact')`;
      const [trg] = await tx<{ n: number }[]>`select count(*)::int as n from pg_trigger
        where tgrelid = 'public.enrolment_price'::regclass and tgname = 'enrolment_price_stamp'`;
      const [fn] = await tx<{ n: number }[]>`select count(*)::int as n from pg_proc where proname = 'enrolment_price_stamp'`;
      return {
        pk: pk.def,
        chk: chk.def,
        grants: grants.map((g) => g.privilege_type),
        cols: cols[0].n,
        stamps: stamps.length,
        trigger: trg.n,
        fn: fn.n,
      };
    });
    expect(r).not.toBeInstanceOf(Error);
    const ok = r as { pk: string; chk: string; grants: string[]; cols: number; stamps: number; trigger: number; fn: number };
    expect(ok.pk).toBe("PRIMARY KEY (tenant_id, branch_id, header_signature)");
    // Back to 0014's list: earlier actions, 0015's schedule chain actions and 0014's own stay.
    expect(ok.chk).toContain("course.fee_changed");
    expect(ok.chk).toContain("attendance.corrected");
    expect(ok.chk).toContain("student.list_viewed");
    expect(ok.chk).toContain("student.viewed");
    expect(ok.chk).not.toContain("import.student_enrolled");
    expect(ok.grants).toContain("UPDATE");
    expect(ok.cols).toBe(0);
    // The transaction stamps and the price stamp trigger go with 0016.
    expect(ok.stamps).toBe(0);
    expect(ok.trigger).toBe(0);
    expect(ok.fn).toBe(0);
  });

  it("refuses while import.student_enrolled audit entries exist", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, data)
               values (${A.id}, 'system', 'import.student_enrolled', 'student', ${leadB2.id}, '{}')`;
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/import\.student_enrolled entries; remove them by hand before rolling back 0016/);
  });
});
