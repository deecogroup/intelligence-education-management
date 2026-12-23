// Active-student usage counts (issue #182, drizzle/0121_usage_counts.sql; defaults rows 261, 262):
// who reads active_student_count (the owner and the `system` actor only), that nobody but
// app_usage_recalculate_month() writes it, the function's guards, the counting rule's edge cases
// (start or end mid-month, finished without an end date, cancelled, paused, two enrolments, a
// branch transfer), idempotency, tenant isolation and the rollback of 0121. Attacked as the APP
// role (iem_app). Runs against the seed (scripts/db/seed-data.mts): the seed holds this month's and
// last month's counts of both tenants. Counting cases use months of 2024 and 2025 and compare
// against the counts before the case, so seeded enrolments do not matter. Every case rolls back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { CLEAR_0121, DOWN_0121, REAPPLY_0121, ROLLBACK_0121, UP_0121 } from "./rollback-0121";
import { REAPPLY_0119, ROLLBACK_0119 } from "./rollback-0119";
import { REAPPLY_0120, ROLLBACK_0120 } from "./rollback-0120";
import { REAPPLY_0122, ROLLBACK_0122 } from "./rollback-0122";
import { endEnrolment } from "./end-enrolment";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [starters] = A.records.courses;
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, t = A): RequestContext => ({
  tenantId: t.id,
  userId: user(role, t),
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : t.users.find((u) => u.role === role)!.branchIds,
});
const system = (t = A, branchIds = t.branches.map((b) => b.id)): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds,
});
const ROLES: StaffRole[] = ["branch_manager", "accountant", "sales", "hr", "teacher"];

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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

/** The PostgreSQL error (code, constraint) of a failing statement, run inside a savepoint. */
async function pgError(tx: Tx, q: ReturnType<typeof sql>): Promise<{ code?: string; constraint?: string; message: string }> {
  try {
    await tx.transaction((sp) => sp.execute(q));
  } catch (e) {
    const c = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint_name?: string; message: string };
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}

type Counted = { branch_id: string; previous_count: number | null; student_count: number };
/** Recalculates a month as the system actor inside the case's transaction, then goes back to `back`. */
async function recalc(tx: Tx, month: string, back: RequestContext = ctx("owner"), as: RequestContext = system()): Promise<Counted[]> {
  await setRequestContext(tx, as);
  const r = await rows<Counted>(tx, sql`select * from app_usage_recalculate_month(${month}::date)`);
  await setRequestContext(tx, back);
  return r;
}
/** Stored counts of a month per branch of tenant A (read as the owner); 0 for a branch without a row. */
async function stored(tx: Tx, month: string): Promise<Record<string, number | null>> {
  const r = await rows<{ branch_id: string; student_count: number }>(
    tx,
    sql`select branch_id, student_count from active_student_count where month = ${month}::date`,
  );
  return Object.fromEntries([B1, B2].map((b) => [b, r.find((x) => x.branch_id === b)?.student_count ?? null]));
}
const count = (r: Record<string, number | null>, b: string) => r[b] ?? 0;

let seq = 0;
async function student(tx: Tx, branchId: string): Promise<string> {
  const code = `US-${++seq}-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Đếm ${code} (Mẫu)`}) returning id`,
  );
  return s.id;
}
async function enrol(
  tx: Tx,
  studentId: string,
  branchId: string,
  start: string,
  end: string | null = null,
  status: "active" | "finished" | "cancelled" = "active",
): Promise<string> {
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status)
        values (${A.id}, ${branchId}, ${studentId}, ${starters.id}, ${start}::date, ${end}::date, 10, ${status}) returning id`,
  );
  return e.id;
}

describe("active_student_count: schema and grants (0121)", () => {
  it("is tenant-owned with forced RLS; the app role may only SELECT; the writer is a pinned definer", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      const [t] = await pg<{ rls: boolean; forced: boolean; sel: boolean; ins: boolean; upd: boolean; del: boolean }[]>`
        select c.relrowsecurity as rls, c.relforcerowsecurity as forced,
               has_table_privilege('iem_app', 'active_student_count', 'SELECT') as sel,
               has_table_privilege('iem_app', 'active_student_count', 'INSERT') as ins,
               has_table_privilege('iem_app', 'active_student_count', 'UPDATE') as upd,
               has_table_privilege('iem_app', 'active_student_count', 'DELETE') as del
          from pg_class c where c.oid = 'public.active_student_count'::regclass`;
      expect(t).toEqual({ rls: true, forced: true, sel: true, ins: false, upd: false, del: false });
      const [f] = await pg<{ secdef: boolean; config: string[]; pub: boolean; app: boolean }[]>`
        select p.prosecdef as secdef, p.proconfig as config,
               exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as pub,
               has_function_privilege('iem_app', p.oid, 'EXECUTE') as app
          from pg_proc p where p.oid = 'public.app_usage_recalculate_month(date)'::regprocedure`;
      expect(f).toEqual({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"], pub: false, app: true });
      // No personal data: ids, the month, a count and timestamps.
      const cols = await pg<{ column_name: string }[]>`
        select column_name from information_schema.columns where table_name = 'active_student_count' order by ordinal_position`;
      expect(cols.map((c) => c.column_name)).toEqual([
        "id", "tenant_id", "branch_id", "month", "student_count", "calculated_at", "created_at", "updated_at",
      ]);
    } finally {
      await pg.end({ timeout: 5 });
    }
  });
});

describe("who reads the counts (#182 AC2)", () => {
  it("the owner reads the seeded counts of every branch; the system actor too", async () => {
    const owner = await inRollback(ctx("owner"), (tx) =>
      rows<{ branch_id: string; months: number }>(tx, sql`select branch_id, count(distinct month)::int as months from active_student_count group by branch_id order by branch_id`),
    );
    expect(owner.map((r) => r.branch_id).sort()).toEqual([B1, B2].sort());
    expect(owner.every((r) => r.months === 2)).toBe(true);
    const sys = await inRollback(system(), (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from active_student_count`));
    expect(sys[0].n).toBe(4);
  });

  it("every other staff role, the anonymous actor and a branch-limited system context read nothing beyond their scope", async () => {
    for (const role of ROLES) {
      const r = await inRollback(ctx(role), (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from active_student_count`));
      expect(r[0].n, role).toBe(0);
    }
    const anon = await inRollback(
      { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] },
      (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from active_student_count`),
    );
    expect(anon[0].n).toBe(0);
    // An owner context limited to one branch sees that branch only (the branch policy holds).
    const one = await inRollback({ ...ctx("owner"), branchIds: [B1] }, (tx) =>
      rows<{ branch_id: string }>(tx, sql`select distinct branch_id from active_student_count`),
    );
    expect(one).toEqual([{ branch_id: B1 }]);
  });

  it("each tenant's owner sees only their own center's rows", async () => {
    for (const me of [A, B]) {
      const r = await inRollback(ctx("owner", me), (tx) =>
        rows<{ mine: number; others: number }>(
          tx,
          sql`select count(*) filter (where tenant_id = ${me.id})::int as mine, count(*) filter (where tenant_id <> ${me.id})::int as others from active_student_count`,
        ),
      );
      expect(r[0].others, me.subdomain).toBe(0);
      expect(r[0].mine, me.subdomain).toBeGreaterThan(0);
    }
  });
});

describe("nobody writes the counts directly", () => {
  it("the owner and the system actor cannot insert, update or delete rows", async () => {
    for (const c of [ctx("owner"), system()]) {
      await inRollback(c, async (tx) => {
        for (const q of [
          sql`insert into active_student_count (tenant_id, branch_id, month, student_count) values (${A.id}, ${B1}, '2020-01-01', 1)`,
          sql`update active_student_count set student_count = 0`,
          sql`delete from active_student_count`,
        ]) {
          expect((await pgError(tx, q)).code, `${c.actorType ?? "user"}: ${q.queryChunks.length}`).toBe("42501");
        }
      });
    }
  });
});

describe("app_usage_recalculate_month guards", () => {
  it("refuses staff roles, a context without every branch, a day that is not the first and a future month", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      for (const role of ["owner", ...ROLES] as StaffRole[]) {
        await setRequestContext(tx, ctx(role));
        const e = await pgError(tx, sql`select * from app_usage_recalculate_month('2025-06-01')`);
        expect([e.code, e.constraint], role).toEqual(["42501", "active_student_count_actor"]);
      }
      await setRequestContext(tx, { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] });
      expect((await pgError(tx, sql`select * from app_usage_recalculate_month('2025-06-01')`)).constraint).toBe("active_student_count_actor");
      await setRequestContext(tx, system(A, [B1]));
      const partial = await pgError(tx, sql`select * from app_usage_recalculate_month('2025-06-01')`);
      expect([partial.code, partial.constraint]).toEqual(["42501", "active_student_count_branches"]);
      await setRequestContext(tx, system());
      const mid = await pgError(tx, sql`select * from app_usage_recalculate_month('2025-06-15')`);
      expect([mid.code, mid.constraint]).toEqual(["22023", "active_student_count_month_check"]);
      const future = await pgError(tx, sql`select * from app_usage_recalculate_month((date_trunc('month', app_tenant_today()) + interval '1 month')::date)`);
      expect([future.code, future.constraint]).toEqual(["22023", "active_student_count_month_future"]);
      // The current month (provisional) is allowed.
      const now = await rows<Counted>(tx, sql`select * from app_usage_recalculate_month(date_trunc('month', app_tenant_today())::date)`);
      expect(now.length).toBeGreaterThan(0);
    });
  });
});

describe("counting rule (#182 AC1; defaults row 261)", () => {
  it("counts students enrolled at any time in the month, per branch, once each", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await recalc(tx, "2025-06-01");
      await recalc(tx, "2025-07-01");
      const juneBefore = await stored(tx, "2025-06-01");
      const julyBefore = await stored(tx, "2025-07-01");

      // Branch 1.
      await enrol(tx, await student(tx, B1), B1, "2025-06-20"); // starts mid-June, open: June and July
      await enrol(tx, await student(tx, B1), B1, "2025-01-10", "2025-06-05", "finished"); // ends mid-June: June only
      await enrol(tx, await student(tx, B1), B1, "2025-01-10", "2025-05-31", "finished"); // ended before June: neither
      await enrol(tx, await student(tx, B1), B1, "2025-07-01"); // starts in July: July only
      await enrol(tx, await student(tx, B1), B1, "2025-06-02", "2025-08-30", "cancelled"); // cancelled: neither
      await enrol(tx, await student(tx, B1), B1, "2025-06-10", null, "finished"); // finished, end unknown: start month only
      const paused = await student(tx, B1); // paused for the whole of June: still counted, June and July
      const pe = await enrol(tx, paused, B1, "2025-01-05", "2025-12-31");
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
                           values (${A.id}, ${B1}, ${pe}, '2025-06-01', '2025-06-30', 'Gia đình đi xa (mẫu)')`);
      const twice = await student(tx, B1); // two enrolments at the branch in June: once
      await enrol(tx, twice, B1, "2025-03-01", "2025-06-10", "finished");
      await enrol(tx, twice, B1, "2025-06-11", "2025-06-30", "finished");

      // A branch transfer on 15 June: the old enrolment ends on the 14th at branch 1, the student
      // moves to branch 2 and the new enrolment starts there on the 15th. June counts at both.
      // Made through app_transfer_enrolment, as the transfer screen makes it.
      const moved = await student(tx, B1);
      const from = await enrol(tx, moved, B1, "2025-02-01");
      await tx.execute(sql`select * from app_transfer_enrolment(${from}::uuid, ${starters.id}::uuid, ${B2}::uuid,
        '2025-06-15'::date, '2025-06-15'::date, 10::integer, null::bigint, null::uuid, 0::bigint, 0::bigint,
        null::integer, 'Chuyển theo nguyện vọng (mẫu)', gen_random_uuid())`);

      const june = await recalc(tx, "2025-06-01");
      const july = await recalc(tx, "2025-07-01");
      const juneAfter = await stored(tx, "2025-06-01");
      const julyAfter = await stored(tx, "2025-07-01");
      return { juneBefore, julyBefore, juneAfter, julyAfter, june, july };
    });
    expect(count(r.juneAfter, B1) - count(r.juneBefore, B1)).toBe(6);
    expect(count(r.juneAfter, B2) - count(r.juneBefore, B2)).toBe(1);
    expect(count(r.julyAfter, B1) - count(r.julyBefore, B1)).toBe(3);
    expect(count(r.julyAfter, B2) - count(r.julyBefore, B2)).toBe(1);
    // The function returns what it stored, with the count it replaced.
    for (const b of [B1, B2]) {
      const row = r.june.find((x) => x.branch_id === b)!;
      expect(row.student_count).toBe(r.juneAfter[b]);
      expect(row.previous_count).toBe(r.juneBefore[b]);
    }
  });
});

describe("idempotency (#182 AC3)", () => {
  it("re-running a month changes nothing; a branch that falls to 0 keeps its row with 0", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const month = "2024-02-01";
      const before = await stored(tx, month);
      const s = await student(tx, B2);
      const e = await enrol(tx, s, B2, "2024-02-10", "2024-02-20", "finished");
      const first = await recalc(tx, month);
      const second = await recalc(tx, month);
      const rowsAfter = await rows<{ n: number }>(tx, sql`select count(*)::int as n from active_student_count where month = ${month}::date`);
      // A backfill after a correction: the enrolment was a mistake.
      await tx.execute(endEnrolment(e, "cancelled"));
      const third = await recalc(tx, month);
      const fourth = await recalc(tx, month);
      return { before, first, second, rowsAfter: rowsAfter[0].n, third, fourth, last: await stored(tx, month) };
    });
    const b2 = (x: Counted[]) => x.find((y) => y.branch_id === B2)!;
    expect(b2(r.first).student_count).toBe(count(r.before, B2) + 1);
    expect(r.second).toEqual(r.first.map((x) => ({ ...x, previous_count: x.student_count })));
    expect(r.rowsAfter).toBe(r.first.length);
    expect(b2(r.third)).toEqual({ branch_id: B2, previous_count: count(r.before, B2) + 1, student_count: count(r.before, B2) });
    expect(b2(r.fourth)).toEqual({ branch_id: B2, previous_count: count(r.before, B2), student_count: count(r.before, B2) });
    expect(r.last[B2]).toBe(count(r.before, B2));
  });

  it("tenant B's run never reads or writes tenant A's rows", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const month = "2024-03-01";
      await enrol(tx, await student(tx, B1), B1, "2024-03-05");
      await recalc(tx, month);
      const a = await stored(tx, month);
      const fromB = await recalc(tx, month, ctx("owner"), system(B));
      return { a, fromB, aAfter: await stored(tx, month) };
    });
    expect(r.fromB.map((x) => x.branch_id).some((b) => b === B1 || b === B2)).toBe(false);
    expect(r.aAfter).toEqual(r.a);
    expect(count(r.a, B1)).toBeGreaterThan(0);
  });
});

describe("rollback of 0121 (owner role, rolled back)", () => {
  it("refuses while usage.recalculated entries exist; drops the table, function and action; REAPPLY puts them back", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ table: boolean; fn: number; action: boolean; older: boolean }[]>`
          select to_regclass('public.active_student_count') is not null as table,
                 (select count(*)::int from pg_proc where proname = 'app_usage_recalculate_month') as fn,
                 (select pg_get_constraintdef(oid) like '%''usage.recalculated''%' from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''user.reactivated''%' from pg_constraint where conname = 'audit_log_action_check') as older`
      )[0];
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'usage.recalculated', 'tenant')`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0121))
          .then(() => "ran")
          .catch((e: Error) => (/remove them by hand before rolling back 0121/.test(e.message) ? "refused" : e.message));
        // 0122 (#145) is newer: ROLLBACK_0121 rolls it back first, then clears 0121's entries and runs its down script.
        await tx.unsafe(ROLLBACK_0121);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0121);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0120);
        await tx.unsafe(REAPPLY_0120);
        await tx.unsafe(ROLLBACK_0119);
        await tx.unsafe(REAPPLY_0119);
        out = { before, refused, down, up, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { table: true, fn: 1, action: true, older: true };
    expect(out!.before).toEqual(on);
    expect(out!.refused).toBe("refused");
    expect(out!.down).toEqual({ table: false, fn: 0, action: false, older: true });
    expect(out!.up).toEqual(on);
    expect(out!.last).toEqual(on);
    expect(ROLLBACK_0121).toBe(`${ROLLBACK_0122}\n${CLEAR_0121}\n${DOWN_0121}`);
    expect(REAPPLY_0121).toBe(`${UP_0121}\n${REAPPLY_0122}`);
    // ROLLBACK_0120 (#144) runs 0121 first and REAPPLY_0120 re-applies it last (0122 only through 0121).
    expect(ROLLBACK_0120.startsWith(`${ROLLBACK_0121}\n`)).toBe(true);
    expect(REAPPLY_0120.endsWith(`\n${REAPPLY_0121}`)).toBe(true);
  });
});
