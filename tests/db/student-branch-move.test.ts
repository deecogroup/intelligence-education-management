// A student changes branch only by a branch transfer (issue #273, drizzle/0067_student_branch_move.sql;
// defaults row 39). Runs against the seed (scripts/db/seed-data.mts): tenant A, the branch manager
// works at branch 1, sales at branch 2, the accountant at both. Every case rolls back.
// * The app role (iem_app) cannot change student.branch_id, whatever the role (owner, branch
//   manager, sales hold app_can_write_student_records) and even after setting the definer's
//   marker itself; tenant B likewise. Other student fields still change.
// * app_transfer_enrolment still moves the student; the marker is cleared after its UPDATE.
// * The copy at the branch left holds the code and name as on leaving (OLD values), even when one
//   UPDATE renames and moves (owner role with the marker, the only session that can).
// * The tuition ledger names a moved student on the old branch's rows for the finance roles of
//   that branch (owner, branch manager, accountant) only.
// * transfer_amount (tenant_id, branch_id, transfer_on) index; rollback of 0067 round trip.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { StaffContext } from "@/lib/auth/session";
import { listTuitionLedger } from "@/modules/records/ledger";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0067, ROLLBACK_0067 } from "./rollback-0067";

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
/** The seed's own branch transfer out of branch 1 (#273, week4.moves). */
const SEED_MOVE = A.records.week4.moves.find((m) => m.fromBranchId === B1)!;
const SEED_MOVER = A.records.students.find((s) => s.id === SEED_MOVE.studentId)!;

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
type PgFailure = { code?: string; constraint?: string } | "ok";
/** The failure of a statement run in a savepoint (so the transaction goes on), or "ok". */
const attempt = (tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> =>
  tx
    .transaction(async (sp) => {
      await sp.execute(q);
    })
    .then((): PgFailure => "ok")
    .catch((e: { cause?: { code?: string; constraint_name?: string } }) => ({ code: e.cause?.code, constraint: e.cause?.constraint_name }));
const REFUSED = { code: "42501", constraint: "student_branch_transfer_only" };

async function enrol(tx: Tx, branchId: string, t = A) {
  const c = `SBM-${randomUUID().slice(0, 8)}`;
  const name = `Học Viên Chuyển Cơ Sở ${c} (Mẫu)`;
  const course = t.records.courses.find((x) => x.billingUnit === "sessions" && x.branchIds.length === 2)!;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${branchId}, ${c}, ${name}) returning id`);
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${t.id}, ${branchId}, ${s.id}, ${course.id}, '2026-09-07'::date, 10) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${t.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${course.id} and f.branch_id = ${branchId}), 3000000, ${user("owner", t).id})`);
  return { studentId: s.id, enrolmentId: e.id, courseId: course.id, code: c, name };
}
const transfer = (enrolmentId: string, courseId: string, to: string) =>
  sql`select * from app_transfer_enrolment(${enrolmentId}::uuid, ${courseId}::uuid, ${to}::uuid, '2026-11-09'::date, '2026-11-09'::date,
        null::integer, null::bigint, null::uuid, 0::bigint, 0::bigint, 0::integer, 'Chuyển cơ sở (mẫu)', ${randomUUID()}::uuid)`;
const branchOf = async (tx: Tx, studentId: string) =>
  (await rows<{ b: string }>(tx, sql`select branch_id as b from student where id = ${studentId}::uuid`))[0]?.b;
const copies = (tx: Tx, studentId: string) =>
  rows<{ branch_id: string; student_code: string; full_name: string }>(
    tx,
    sql`select branch_id, student_code, full_name from student_former_branch where student_id = ${studentId}::uuid order by branch_id`,
  );

describe("student.branch_id changes only inside app_transfer_enrolment (#273, 0067)", () => {
  it("owner, branch manager and sales cannot move a student directly, even with the marker set; other fields still change", async () => {
    for (const [role, from] of [
      ["owner", B1],
      ["branch_manager", B1],
      ["sales", B2],
    ] as const) {
      const r = await inRollback(ctx("owner"), async (tx) => {
        const s = await enrol(tx, from);
        const other = from === B1 ? B2 : B1;
        await setRequestContext(tx, ctx(role, role === "owner" ? undefined : [B1, B2]));
        const direct = await attempt(tx, sql`update student set branch_id = ${other} where id = ${s.studentId}::uuid`);
        // The marker is a plain setting the app role can write; the guard also wants the table owner.
        await tx.execute(sql`select set_config('app.student_branch_move', ${s.studentId}, true)`);
        const marked = await attempt(tx, sql`update student set branch_id = ${other} where id = ${s.studentId}::uuid`);
        const renamed = await attempt(tx, sql`update student set full_name = ${`${s.name} Sửa`}, branch_id = ${other} where id = ${s.studentId}::uuid`);
        const same = await attempt(tx, sql`update student set full_name = ${`${s.name} Sửa`}, branch_id = ${from} where id = ${s.studentId}::uuid`);
        return { direct, marked, renamed, same, branch: await branchOf(tx, s.studentId), copies: await copies(tx, s.studentId) };
      });
      expect(r.direct, role).toEqual(REFUSED);
      expect(r.marked, role).toEqual(REFUSED);
      // One UPDATE that renames and moves cannot plant a name at the branch left.
      expect(r.renamed, role).toEqual(REFUSED);
      expect(r.same, role).toBe("ok");
      expect(r.branch, role).toBe(from);
      expect(r.copies, role).toEqual([]);
    }
  });

  it("in the other center too", async () => {
    const [b1, b2] = B.branches.map((b) => b.id);
    const r = await inRollback(ctx("owner", undefined, B), async (tx) => {
      const s = await enrol(tx, b1, B);
      return { direct: await attempt(tx, sql`update student set branch_id = ${b2} where id = ${s.studentId}::uuid`), branch: await branchOf(tx, s.studentId) };
    });
    expect(r).toEqual({ direct: REFUSED, branch: b1 });
  });

  it("the seed obeys the rule: every copy is of a student moved by a branch transfer from that branch", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ n: number; unexplained: number }>(
        tx,
        sql`select count(*)::int as n,
                   count(*) filter (where not exists (
                     select 1 from transfer t join enrolment e on e.id = t.from_enrolment_id
                      where t.kind = 'branch' and t.branch_id = f.branch_id and e.student_id = f.student_id))::int as unexplained
              from student_former_branch f`,
      ),
    );
    expect(r).toEqual([{ n: 2, unexplained: 0 }]);
  });

  it("a branch transfer moves the student, keeps the code and name as on leaving, and clears the marker", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await enrol(tx, B1);
      await tx.execute(transfer(s.enrolmentId, s.courseId, B2));
      const [m] = await rows<{ v: string | null }>(tx, sql`select current_setting('app.student_branch_move', true) as v`);
      // Renamed after the move: the copy keeps the name the student had at branch 1.
      await tx.execute(sql`update student set full_name = ${`${s.name} Sửa`} where id = ${s.studentId}::uuid`);
      return { s, branch: await branchOf(tx, s.studentId), marker: m.v, copies: await copies(tx, s.studentId) };
    });
    expect(r.branch).toBe(B2);
    expect(r.marker).toBe("");
    expect(r.copies).toEqual([{ branch_id: B1, student_code: r.s.code, full_name: r.s.name }]);
  });

  it("the copy holds OLD values even when one UPDATE renames and moves (owner role with the marker)", async () => {
    const r = await inRollback(
      ctx("owner"),
      async (tx) => {
        const s = await enrol(tx, B1);
        const unmarked = await attempt(tx, sql`update student set branch_id = ${B2} where id = ${s.studentId}::uuid`);
        await tx.execute(sql`select set_config('app.student_branch_move', ${s.studentId}, true)`);
        await tx.execute(sql`update student set full_name = 'Tên Mới (Mẫu)', student_code = 'SBM-NEW', branch_id = ${B2} where id = ${s.studentId}::uuid`);
        return { s, unmarked, copies: await copies(tx, s.studentId) };
      },
      owner.db,
    );
    // Even the table owner needs the marker for this student.
    expect(r.unmarked).toEqual(REFUSED);
    expect(r.copies).toEqual([{ branch_id: B1, student_code: r.s.code, full_name: r.s.name }]);
  });
});

describe("the tuition ledger names a moved student at the branch left (#273, 0067)", () => {
  const seedRow = async (c: StaffContext) =>
    inRollback(c, async (tx) => (await listTuitionLedger(tx, { branchIds: c.branchIds }, null, 200)).items.find((x) => x.enrolmentId === SEED_MOVE.fromEnrolmentId));

  it("owner, branch manager and accountant of the old branch see the code and name as on leaving", async () => {
    for (const c of [ctx("owner", [B1]), ctx("branch_manager"), ctx("accountant", [B1])]) {
      const row = await seedRow(c);
      expect(row, c.role).toMatchObject({ studentId: SEED_MOVER.id, studentCode: SEED_MOVER.studentCode, studentName: SEED_MOVER.fullName, branchId: B1 });
    }
    // Holding both branches: the live row.
    expect(await seedRow(ctx("owner"))).toMatchObject({ studentCode: SEED_MOVER.studentCode, studentName: SEED_MOVER.fullName });
  });

  it("sales of the old branch read the row's tuition but not the name; the new branch and the other center see no row", async () => {
    const sales = await seedRow(ctx("sales", [B1]));
    expect(sales).toBeDefined();
    expect(sales!.studentName ?? "").toBe("");
    expect(sales!.studentCode ?? "").toBe("");
    expect(await seedRow(ctx("accountant", [B2]))).toBeUndefined();
    const theirs = await inRollback(ctx("owner", undefined, B), async (tx) =>
      rows(tx, sql`select * from app_tuition_ledger_rows(array[${B1}, ${B2}]::uuid[], null, null, null, null, null, null)`),
    );
    expect(theirs).toEqual([]);
  });

  it("a fresh transfer: the old branch's manager reads the name as on leaving, sorted by it", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await enrol(tx, B1);
      await tx.execute(transfer(s.enrolmentId, s.courseId, B2));
      await setRequestContext(tx, ctx("branch_manager"));
      const [row] = await rows<{ student_code: string; student_name: string; sort_name: string }>(
        tx,
        sql`select student_code, student_name, sort_name from app_tuition_ledger_rows(array[${B1}]::uuid[], null, null, null, null, null, null)
             where enrolment_id = ${s.enrolmentId}::uuid`,
      );
      const [fold] = await rows<{ f: string }>(tx, sql`select app_fold_text(${s.name}) as f`);
      return { s, row, fold: fold.f };
    });
    expect(r.row).toEqual({ student_code: r.s.code, student_name: r.s.name, sort_name: r.fold });
  });
});

describe("rollback of 0067 (drizzle/down/0067_student_branch_move.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  /** A function's body as written in a migration file. */
  const bodyIn = (file: string, header: string) => {
    const text = readFileSync(path.join(DIR, file), "utf8");
    const block = text.slice(text.indexOf(header));
    return block.slice(block.indexOf("AS $$") + "AS $$".length, block.indexOf("\n$$;") + 1);
  };
  const PREVIOUS = {
    app_transfer_enrolment: bodyIn("0053_transfer_as_of.sql", "CREATE OR REPLACE FUNCTION app_transfer_enrolment("),
    app_student_former_branch_track: bodyIn("0060_student_former_branch.sql", "CREATE FUNCTION app_student_former_branch_track("),
    app_tuition_ledger_rows: bodyIn("0044_tuition_ledger.sql", "CREATE FUNCTION app_tuition_ledger_rows("),
  };
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ trg: number; fn: number; idx: number; srcs: Record<string, string>; app_exec: boolean }[]>`
        select (select count(*)::int from pg_trigger where tgname = 'student_branch_transfer_only') as trg,
               (select count(*)::int from pg_proc where proname = 'app_student_branch_transfer_only') as fn,
               (select count(*)::int from pg_indexes where indexname = 'transfer_amount_tenant_branch_on_idx') as idx,
               (select jsonb_object_agg(proname, prosrc) from pg_proc
                 where proname in ('app_transfer_enrolment', 'app_student_former_branch_track', 'app_tuition_ledger_rows')) as srcs,
               has_function_privilege('iem_app', 'app_tuition_ledger_rows(uuid[], text[], text[], uuid, uuid, date, date)', 'EXECUTE') as app_exec`
    )[0];

  it("drops the guard and the index, restores the previous bodies exactly, and applies again", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: { before: Awaited<ReturnType<typeof state>>; down: Awaited<ReturnType<typeof state>>; up: Awaited<ReturnType<typeof state>> } | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        await tx.unsafe(ROLLBACK_0067); // newest first: 0077, 0075, 0073, 0072, 0070, 0068, then 0067
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0067); // 0067, 0068, 0070, 0072, 0073, 0075, then 0077
        out = { before, down, up: await state(tx) };
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out!.before).toMatchObject({ trg: 1, fn: 1, idx: 1, app_exec: true });
    expect(out!.down).toMatchObject({ trg: 0, fn: 0, idx: 0, app_exec: true, srcs: PREVIOUS });
    expect(out!.up).toEqual(out!.before);
    for (const [name, src] of Object.entries(out!.before.srcs)) expect(src, name).not.toBe(PREVIOUS[name as keyof typeof PREVIOUS]);
  });
});
