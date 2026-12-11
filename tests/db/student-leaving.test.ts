// When students left (issue #169, drizzle/0077_student_leaving.sql; architecture.md §4 "Migrated:
// students report and student_leaving (#169)"). Runs as the APP role (iem_app) against the seed
// (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and teacher at both. Every case rolls back; nothing is committed.
// * The trigger: a move to `left` opens a row at the student's branch with the reason, a reason
//   change while left follows, a return closes the row and leaving again opens a second one; after
//   a branch transfer while left, a user of the new branch still reaches the row at the old one
//   (also an import undo by that user); the owner role gains nothing from the writer's flag
//   outside a trigger.
// * Students saved as left by an Excel import get no row; an enrolment import's undo reopens the
//   row its commit closed and writes no new one.
// * Who reads the rows: the student-records roles of the branch; nobody writes them from the app.
// * The audit actions and their category; the down migration and the backfill.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { AUDIT_RESTRICTED_ACTIONS } from "@/lib/audit/actions";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0077, REAPPLY_0077, ROLLBACK_0077 } from "./rollback-0077";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[], t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds),
});
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
/** The SQLSTATE of a statement run in a savepoint (so the transaction goes on), or "ok". */
const code = (tx: Tx, q: ReturnType<typeof sql>) =>
  tx
    .transaction(async (sp) => {
      await sp.execute(q);
    })
    .then(() => "ok")
    .catch((e: { cause?: { code?: string }; code?: string }) => e.cause?.code ?? e.code ?? String(e));

let seq = 0;
async function newStudent(tx: Tx, branchId: string, extra: { status?: string; importJobId?: string } = {}) {
  const c = `SLV-${++seq}-${Date.now().toString(36)}`;
  const status = extra.status ?? "enrolled";
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name, status, leaving_reason, import_job_id)
        values (${A.id}, ${branchId}, ${c}, ${`Học Viên Nghỉ ${c} (Mẫu)`}, ${status},
                ${status === "left" ? "other" : null}, ${extra.importJobId ?? null}) returning id`,
  );
  return s.id;
}
const setStatus = (tx: Tx, studentId: string, status: string, reason: string | null) =>
  tx.execute(sql`update student set status = ${status}, leaving_reason = ${reason} where id = ${studentId}::uuid`);
type LeavingRow = { branch_id: string; leaving_reason: string | null; open: boolean; xact: boolean };
const leavings = (tx: Tx, studentId: string) =>
  rows<LeavingRow>(
    tx,
    sql`select branch_id, leaving_reason, returned_at is null as open, returned_xact is not null as xact
          from student_leaving where student_id = ${studentId}::uuid order by left_at, returned_at nulls last`,
  );

describe("student_leaving: the trigger (#169, 0077)", () => {
  it("leaving opens a row at the student's branch; a reason change follows; a return closes it; leaving again adds one", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await newStudent(tx, B1);
      expect(await leavings(tx, s)).toEqual([]);
      await setStatus(tx, s, "left", "price");
      expect(await leavings(tx, s)).toEqual([{ branch_id: B1, leaving_reason: "price", open: true, xact: false }]);
      await setStatus(tx, s, "left", "schedule");
      expect(await leavings(tx, s)).toEqual([{ branch_id: B1, leaving_reason: "schedule", open: true, xact: false }]);
      // Another edit of the student changes nothing.
      await tx.execute(sql`update student set school = 'Trường Mẫu' where id = ${s}::uuid`);
      await setStatus(tx, s, "enrolled", null);
      expect(await leavings(tx, s)).toEqual([{ branch_id: B1, leaving_reason: "schedule", open: false, xact: true }]);
      await setStatus(tx, s, "left", null);
      expect(await leavings(tx, s)).toEqual([
        { branch_id: B1, leaving_reason: "schedule", open: false, xact: true },
        { branch_id: B1, leaving_reason: null, open: true, xact: false },
      ]);
    });
  });

  it("a lead marked left by hand gets a row without a reason; a student added as left by hand gets one too", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const lead = await newStudent(tx, B2, { status: "lead" });
      await setStatus(tx, lead, "left", null);
      expect(await leavings(tx, lead)).toEqual([{ branch_id: B2, leaving_reason: null, open: true, xact: false }]);
      const added = await newStudent(tx, B2, { status: "left" });
      expect(await leavings(tx, added)).toEqual([{ branch_id: B2, leaving_reason: "other", open: true, xact: false }]);
    });
  });

  it("after a branch transfer while left, a user of the new branch re-reasons and closes the row at the old branch, then leaves again", async () => {
    // Review B1 on PR #284: the open row stays at branch 1 when a left student's active enrolment
    // moves them to branch 2 (app_transfer_enrolment does not look at the status).
    await inRollback(ctx("owner"), async (tx) => {
      const s = await newStudent(tx, B1);
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B1}, ${s}, ${COURSE.id}, '2026-01-05', ${COURSE.sessionCount}) returning id`,
      );
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           select ${A.id}, ${B1}, ${e.id}, 1, f.fee_vnd, 20000000
                             from enrolment x left join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                            where x.id = ${e.id}`);
      await setStatus(tx, s, "left", "price");
      const to = A.records.courses.find((c) => c.branchIds.includes(B2))!;
      await tx.execute(sql`select * from app_transfer_enrolment(${e.id}::uuid, ${to.id}::uuid, ${B2}::uuid, '2026-02-05'::date,
            '2026-02-05'::date, null::integer, null::bigint, null::uuid, 0::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)',
            ${crypto.randomUUID()}::uuid)`);
      const [moved] = await rows<{ branch_id: string; status: string }>(tx, sql`select branch_id, status from student where id = ${s}::uuid`);
      expect(moved).toEqual({ branch_id: B2, status: "left" });

      // A branch-2-only user: a reason change reaches the open row at branch 1 ...
      await setRequestContext(tx, ctx("branch_manager", [B2]));
      await setStatus(tx, s, "left", "schedule");
      // ... a return closes it ...
      await setStatus(tx, s, "enrolled", null);
      // ... and leaving again opens a second row at branch 2 (no unique violation).
      await setStatus(tx, s, "left", "moved");
      await setRequestContext(tx, ctx("owner"));
      expect(await leavings(tx, s)).toEqual([
        { branch_id: B1, leaving_reason: "schedule", open: false, xact: true },
        { branch_id: B2, leaving_reason: "moved", open: true, xact: false },
      ]);
      // The branch-2 user still reads only the branch-2 row (the writer's reach is not theirs).
      await setRequestContext(tx, ctx("branch_manager", [B2]));
      expect(await leavings(tx, s)).toEqual([{ branch_id: B2, leaving_reason: "moved", open: true, xact: false }]);
      // Setting the writer's flag by hand gives the app role nothing: its policies are TO iem_owner.
      await tx.execute(sql`select set_config('app.student_leaving_writer', 'on', true)`);
      expect(await leavings(tx, s)).toHaveLength(1);
      expect(await code(tx, sql`update student_leaving set leaving_reason = 'price' where student_id = ${s}::uuid`)).toBe("42501");
    });
  });

  it("orders leavings by seq when left_at ties", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await newStudent(tx, B1);
      await setStatus(tx, s, "left", "price");
      await setStatus(tx, s, "enrolled", null);
      await setStatus(tx, s, "left", "moved");
      const r = await rows<{ seq: number; reason: string }>(
        tx,
        sql`select seq::int as seq, leaving_reason as reason from student_leaving where student_id = ${s}::uuid order by seq`,
      );
      expect(r.map((x) => x.reason)).toEqual(["price", "moved"]);
      expect(r[1].seq).toBeGreaterThan(r[0].seq);
    });
  });

  it("a student saved as left by an Excel import gets no row (the day is unknown)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [job] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B1}, ${user("owner").id}, 'students', 'imports/leaving.xlsx', 'leaving.xlsx', '{a}', 1, 'validated') returning id`,
      );
      await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
      const s = await newStudent(tx, B1, { status: "left", importJobId: job.id });
      expect(await leavings(tx, s)).toEqual([]);
    });
  });

  it("an enrolment import's undo reopens the leaving its commit closed, and writes none for a student who had no row", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const tracked = await newStudent(tx, B1);
      await setStatus(tx, tracked, "left", "moved");
      const [studentsJob] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B1}, ${user("owner").id}, 'students', 'imports/s.xlsx', 's.xlsx', '{a}', 1, 'validated') returning id`,
      );
      await tx.execute(sql`update import_job set status = 'committed' where id = ${studentsJob.id}`);
      const imported = await newStudent(tx, B1, { status: "left", importJobId: studentsJob.id });

      // The enrolment import's commit (as tests/db/import-undo.test.ts): both come back.
      const [job] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B1}, ${user("owner").id}, 'enrolments', 'imports/e.xlsx', 'e.xlsx', '{a}', 2, 'validated') returning id`,
      );
      for (const [i, s] of [tracked, imported].entries()) {
        await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id)
            values (${A.id}, ${B1}, ${job.id}, ${i + 2}, '{}', 'valid', 'create', ${s})`);
      }
      await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
      for (const s of [tracked, imported]) {
        await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, import_job_id)
            values (${A.id}, ${B1}, ${s}, ${COURSE.id}, '2025-01-06', 'import', ${job.id})`);
        await setStatus(tx, s, "enrolled", null);
      }
      expect(await leavings(tx, tracked)).toEqual([{ branch_id: B1, leaving_reason: "moved", open: false, xact: true }]);
      expect(await leavings(tx, imported)).toEqual([]);

      // The undo: the job first (stamps undone_xact), then the previous statuses.
      await tx.execute(sql`delete from enrolment where import_job_id = ${job.id}`);
      await tx.execute(sql`update import_job set status = 'undone' where id = ${job.id}`);
      for (const s of [tracked, imported]) await setStatus(tx, s, "left", s === tracked ? "moved" : "other");
      expect(await leavings(tx, tracked)).toEqual([{ branch_id: B1, leaving_reason: "moved", open: true, xact: false }]);
      expect(await leavings(tx, imported)).toEqual([]);
    });
  });
  it("an import undo after a branch transfer reopens the row at a branch the undoing user does not hold", async () => {
    // Review S3 on PR #284: the student leaves at branch 1, a transfer moves them to branch 2
    // (the open row stays at branch 1), an enrolment import at branch 2 brings them back (closes
    // that row), and a branch-2-only user undoes the import: the row at branch 1 is reopened
    // (the writer's reach), and the user still cannot read it.
    await inRollback(ctx("owner"), async (tx) => {
      const s = await newStudent(tx, B1);
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B1}, ${s}, ${COURSE.id}, '2026-01-05', ${COURSE.sessionCount}) returning id`,
      );
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           select ${A.id}, ${B1}, ${e.id}, 1, f.fee_vnd, 20000000
                             from enrolment x left join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                            where x.id = ${e.id}`);
      await setStatus(tx, s, "left", "price");
      const to = A.records.courses.find((c) => c.branchIds.includes(B2))!;
      await tx.execute(sql`select * from app_transfer_enrolment(${e.id}::uuid, ${to.id}::uuid, ${B2}::uuid, '2026-02-05'::date,
            '2026-02-05'::date, null::integer, null::bigint, null::uuid, 0::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)',
            ${crypto.randomUUID()}::uuid)`);

      // A branch-2-only user imports enrolments at branch 2: the student comes back.
      await setRequestContext(tx, ctx("branch_manager", [B2]));
      const [job] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B2}, ${user("branch_manager").id}, 'enrolments', 'imports/e2.xlsx', 'e2.xlsx', '{a}', 1, 'validated') returning id`,
      );
      await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, student_id)
          values (${A.id}, ${B2}, ${job.id}, 2, '{}', 'valid', 'create', ${s})`);
      await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
      await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, import_job_id)
          values (${A.id}, ${B2}, ${s}, ${to.id}, '2026-03-02', 'import', ${job.id})`);
      await setStatus(tx, s, "enrolled", null);
      expect(await leavings(tx, s)).toEqual([]); // the row is at branch 1
      await setRequestContext(tx, ctx("owner"));
      expect(await leavings(tx, s)).toEqual([{ branch_id: B1, leaving_reason: "price", open: false, xact: true }]);

      // The same user undoes the import: the row at branch 1 reopens, no new row at branch 2.
      await setRequestContext(tx, ctx("branch_manager", [B2]));
      await tx.execute(sql`delete from enrolment where import_job_id = ${job.id}`);
      await tx.execute(sql`update import_job set status = 'undone' where id = ${job.id}`);
      await setStatus(tx, s, "left", "price");
      expect(await leavings(tx, s)).toEqual([]);
      await setRequestContext(tx, ctx("owner"));
      expect(await leavings(tx, s)).toEqual([{ branch_id: B1, leaving_reason: "price", open: true, xact: false }]);
    });
  });
});

describe("student_leaving: who reads it", () => {
  it("the student-records roles of the branch read it; HR, teachers, another branch and another center do not", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await newStudent(tx, B1);
      await setStatus(tx, s, "left", "unhappy");
      const seen = async (c: StaffContext) => {
        await setRequestContext(tx, c);
        return (await leavings(tx, s)).length;
      };
      expect(await seen(ctx("owner"))).toBe(1);
      expect(await seen(ctx("branch_manager"))).toBe(1);
      expect(await seen(ctx("accountant"))).toBe(1);
      expect(await seen(ctx("sales", [B1]))).toBe(1);
      // The role is the only reason: each holds branch 1 here.
      for (const role of ["hr", "teacher"] as const) expect(await seen(ctx(role, [B1, B2])), role).toBe(0);
      expect(await seen(ctx("sales", [B2]))).toBe(0);
      expect(await seen(ctx("branch_manager", [B2]))).toBe(0);
      expect(await seen(ctx("owner", undefined, B))).toBe(0);
    });
  });

  it("the app writes nothing: insert, update, delete and the trigger function are refused, even for the owner", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await newStudent(tx, B1);
      await setStatus(tx, s, "left", "finished");
      expect(await code(tx, sql`insert into student_leaving (tenant_id, branch_id, student_id) values (${A.id}, ${B1}, ${s})`)).toBe("42501");
      expect(await code(tx, sql`update student_leaving set leaving_reason = 'price' where student_id = ${s}::uuid`)).toBe("42501");
      expect(await code(tx, sql`delete from student_leaving where student_id = ${s}::uuid`)).toBe("42501");
      expect(await code(tx, sql`select app_student_leaving_track()`)).toBe("42501");
      expect(await leavings(tx, s)).toHaveLength(1);
    });
  });

  it("the owner role gains nothing from the writer's flag outside a trigger", async () => {
    // Review S1 on PR #284: the writer policies also need pg_trigger_depth() > 0, so an owner-role
    // definer that reads or writes student_leaving outside a trigger stays at the caller's
    // branches even when the caller has set app.student_leaving_writer.
    const owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
    try {
      await withTenant(
        ctx("owner"),
        async (tx) => {
          const s = await newStudent(tx, B1);
          await setStatus(tx, s, "left", "price");
          await setRequestContext(tx, ctx("branch_manager", [B2]));
          await tx.execute(sql`select set_config('app.student_leaving_writer', 'on', true)`);
          expect(await leavings(tx, s)).toEqual([]);
          const upd = await rows<{ id: string }>(
            tx,
            sql`update student_leaving set leaving_reason = 'moved' where student_id = ${s}::uuid returning id`,
          );
          expect(upd).toEqual([]);
          await setRequestContext(tx, ctx("owner"));
          expect(await leavings(tx, s)).toEqual([{ branch_id: B1, leaving_reason: "price", open: true, xact: false }]);
          throw new Rollback();
        },
        owner.db,
      ).catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    } finally {
      await owner.close();
    }
  });

  it("a deleted student takes their rows along", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await newStudent(tx, B1, { status: "lead" });
      await setStatus(tx, s, "left", null);
      await tx.execute(sql`delete from student where id = ${s}::uuid`);
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from student_leaving where student_id = ${s}::uuid`);
      expect(n).toBe(0);
    });
  });
});

describe("students report audit actions (0077)", () => {
  it("are tuition entries in the database and in code", async () => {
    const out = await inRollback(ctx("owner"), (tx) =>
      rows<{ a: string | null; b: string | null }>(
        tx,
        sql`select app_audit_action_category('student_report.list_viewed') as a, app_audit_action_category('student_report.exported') as b`,
      ),
    );
    expect(out).toEqual([{ a: "tuition", b: "tuition" }]);
    expect(AUDIT_RESTRICTED_ACTIONS["student_report.list_viewed"]).toBe("tuition");
    expect(AUDIT_RESTRICTED_ACTIONS["student_report.exported"]).toBe("tuition");
  });
});

describe("rollback of 0077 (drizzle/down/0077_student_leaving.sql)", () => {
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
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ tbl: boolean; fn: number; trg: number; actions: string; cat: string | null; renewal: string | null; finance: string | null; sales: string | null }[]>`
        select to_regclass('public.student_leaving') is not null as tbl,
               (select count(*)::int from pg_proc where proname = 'app_student_leaving_track') as fn,
               (select count(*)::int from pg_trigger where tgname like 'student_leaving_track%') as trg,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions,
               app_audit_action_category('student_report.exported') as cat,
               app_audit_action_category('renewal.contacted') as renewal,
               app_audit_action_category('finance_report.exported') as finance,
               app_audit_action_category('sales_target.set') as sales`
    )[0];

  it("refuses while a students report entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'student_report.exported', 'branch', ${B1})`;
      await tx.unsafe(DOWN_0077);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has students report entries; remove them by hand before rolling back 0077/);
  });

  it("drops the table, function and triggers and restores 0075's lists; the up file restores them and backfills from the audit log", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, DOWN_0077);
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0077);
      const down = await state(tx);
      // While 0077 is not there: one student leaves with an audit entry, one is left without one.
      await tx.unsafe(`ALTER TABLE student NO FORCE ROW LEVEL SECURITY; ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`);
      const [withEntry, withoutEntry] = await tx<{ id: string }[]>`
        select id from student where tenant_id = ${A.id} and branch_id = ${B1} and status = 'enrolled' order by id limit 2`;
      await tx`update student set status = 'left', leaving_reason = 'price' where id in (${withEntry.id}, ${withoutEntry.id})`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id, data, occurred_at)
               values (${A.id}, ${B1}, 'system', 'student.updated', 'student', ${withEntry.id},
                       '{"fields": ["status"], "statusFrom": "enrolled", "statusTo": "left"}'::jsonb, '2026-03-10T03:00:00Z')`;
      await tx.unsafe(REAPPLY_0077); // 0077, then 0079 (promotion setup, #110), 0082 (make-up credits, #125), 0083 (#290) and 0084 (#111), newest last
      const up = await state(tx);
      await tx.unsafe(`ALTER TABLE student_leaving NO FORCE ROW LEVEL SECURITY`);
      const backfilled = await tx<{ student_id: string; branch_id: string; leaving_reason: string; left_at: Date }[]>`
        select student_id, branch_id, leaving_reason, left_at from student_leaving where student_id in (${withEntry.id}, ${withoutEntry.id})`;
      await tx.unsafe(`ALTER TABLE student_leaving FORCE ROW LEVEL SECURITY`);
      const forced = await tx<{ relname: string; f: boolean }[]>`
        select relname, relforcerowsecurity as f from pg_class where relname in ('audit_log', 'student', 'student_leaving') order by 1`;
      return { before, down, up, backfilled, withEntry: withEntry.id, forced };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ tbl: true, fn: 1, trg: 2, cat: "tuition", renewal: "tuition", finance: "tuition", sales: "commission" });
    expect(out.before.actions).toContain("'student_report.exported'");
    expect(out.down).toMatchObject({ tbl: false, fn: 0, trg: 0, cat: null, renewal: "tuition", finance: "tuition", sales: "commission" });
    expect(out.down.actions).not.toContain("student_report");
    expect(out.down.actions).toContain("'renewal.updated'");
    expect(out.down.actions).toContain("'finance_report.exported'");
    expect(out.down.actions).toContain("'commission_statement.exported'");
    expect(out.down.actions).toContain("'sales_target.cleared'"); // 0075's list
    expect(out.up).toEqual(out.before);
    expect(out.backfilled).toEqual([
      { student_id: out.withEntry, branch_id: B1, leaving_reason: "price", left_at: new Date("2026-03-10T03:00:00Z") },
    ]);
    expect(out.forced.every((r) => r.f)).toBe(true);
  });
});
