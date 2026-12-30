// Teacher pay and waiting lists (issue #116, drizzle/0087_pay_and_waiting_lists.sql; defaults rows
// 8, 13, 40, 64, 210-213): who reads and writes pay_rate, payroll_period, pay_statement,
// pay_statement_line and waiting_list_entry, exactly as roles.md says (AC1, AC2, AC4, AC6); a
// teacher's own approved statements from a branch no longer theirs (AC3, the definers); approved
// statements and their lines never change, corrections go on a later period (AC5); the guards on
// session lines, rates and periods; and the rollback. Everything is attacked as the APP role
// (iem_app), the role the app uses. Runs against the seed (scripts/db/seed-data.mts, makePay):
// tenant A, the branch manager works at branch 1, sales at branch 2, accountant, HR and the teacher
// login at both. Teacher 1 (the login) teaches at both branches, teacher 2 at branch 1, teacher 3
// at branch 2. Period 2020-01 is approved (approved statements T1@B1, T1@B2, T2@B1, T3@B2), period
// 2020-02 open (drafts T1@B1, T3@B2); one adjustment line per statement; one waiting entry per
// branch. Every case rolls back.
import { sql, type SQL } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { roundVnd } from "@/lib/money/round-core";
import { can, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { CLEAR_0087, DOWN_0087, REAPPLY_0087, ROLLBACK_0087, UP_0087 } from "./rollback-0087";
import { REAPPLY_0083, ROLLBACK_0083 } from "./rollback-0083";
import { REAPPLY_0084, ROLLBACK_0084 } from "./rollback-0084";
import { REAPPLY_0085, ROLLBACK_0085 } from "./rollback-0085";
import { REAPPLY_0086, ROLLBACK_0086 } from "./rollback-0086";
import { REAPPLY_0089, ROLLBACK_0089 } from "./rollback-0089";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: user(role),
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : A.users.find((u) => u.role === role)!.branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const ANON: RequestContext = { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] };
const OWNER_B: RequestContext = {
  tenantId: B.id,
  userId: B.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: B.branches.map((b) => b.id),
};

const P = A.records.pay;
const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);
const [PERIOD1, PERIOD2] = P.periods.map((p) => p.id);
const [S1_T1_B1, S1_T1_B2, S1_T2_B1, S1_T3_B2, S2_T1_B1, S2_T3_B2] = P.statements.map((s) => s.id);
const lineOf = (statementId: string) => P.lines.find((l) => l.statementId === statementId)!.id;
const rateOf = (teacherId: string, branchId: string) => P.rates.find((r) => r.teacherId === teacherId && r.branchId === branchId)!;
const TZ = "Asia/Ho_Chi_Minh";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: SQL): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    type E = { message: string; code?: string; constraint_name?: string };
    const err = e as E & { cause?: E };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const list = (ids: string[]) => sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `);
const RLS = /row-level security/;

const SEEDED = {
  rates: P.rates.map((r) => r.id),
  periods: P.periods.map((p) => p.id),
  statements: P.statements.map((s) => s.id),
  lines: P.lines.map((l) => l.id),
  waiting: P.waitingList.map((w) => w.id),
};
type Seen = Record<keyof typeof SEEDED, string[]>;
/** The seeded ids of each table the current context reads, sorted. */
async function seen(tx: Tx): Promise<Seen> {
  const q = async (table: string, ids: string[]) =>
    (await rows<{ id: string }>(tx, sql`select id from ${sql.identifier(table)} where id in (${list(ids)}) order by id`)).map((r) => r.id);
  return {
    rates: await q("pay_rate", SEEDED.rates),
    periods: await q("payroll_period", SEEDED.periods),
    statements: await q("pay_statement", SEEDED.statements),
    lines: await q("pay_statement_line", SEEDED.lines),
    waiting: await q("waiting_list_entry", SEEDED.waiting),
  };
}
/** What a reader of `branches` sees of the seed (teacher: own rows only, statements only approved). */
function expected(branches: string[], opts: { teacher?: string; waiting?: boolean; periods?: boolean } = {}): Seen {
  const own = (t: string) => opts.teacher === undefined || t === opts.teacher;
  const statements = P.statements.filter((s) => branches.includes(s.branchId) && own(s.teacherId) && (opts.teacher === undefined || s.approve));
  return {
    rates: P.rates.filter((r) => branches.includes(r.branchId) && own(r.teacherId)).map((r) => r.id).sort(),
    periods: opts.periods === false ? [] : [...SEEDED.periods].sort(),
    statements: statements.map((s) => s.id).sort(),
    lines: P.lines.filter((l) => statements.some((s) => s.id === l.statementId)).map((l) => l.id).sort(),
    waiting: opts.waiting ? P.waitingList.filter((w) => branches.includes(w.branchId)).map((w) => w.id).sort() : [],
  };
}
const NONE: Seen = { rates: [], periods: [], statements: [], lines: [], waiting: [] };

/** As the owner: a November 2026 period (the seed's taught sessions are in November 2026). */
async function novemberPeriod(tx: Tx): Promise<string> {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-01', '2026-11-30') returning id`,
  );
  return p.id;
}
async function statement(tx: Tx, periodId: string, branchId: string, teacherId: string): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${branchId}, ${periodId}, ${teacherId}) returning id`,
  );
  return s.id;
}
/** Sessions at a branch: taught (or not) by a teacher (as teacher or substitute), in November 2026, by start. */
async function sessions(tx: Tx, branchId: string, teacherId: string, status: "taught" | "scheduled"): Promise<string[]> {
  return (
    await rows<{ id: string }>(
      tx,
      sql`select id from class_session
           where branch_id = ${branchId} and coalesce(substitute_teacher_id, teacher_id) = ${teacherId} and status = ${status}
             and (starts_at at time zone ${TZ})::date between '2026-11-01' and '2026-12-31'
           order by starts_at, id`,
    )
  ).map((r) => r.id);
}
const sessionLine = (statementId: string, branchId: string, teacherId: string, sessionId: string, rate: { id: string; unit: string; amountVnd: number } | null) =>
  rate
    ? sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd)
          values (${A.id}, ${branchId}, ${statementId}, ${teacherId}, 'session', ${sessionId}, ${rate.id}, ${rate.unit}, 1, ${rate.amountVnd}, ${rate.amountVnd})
          returning id`
    : sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, quantity)
          values (${A.id}, ${branchId}, ${statementId}, ${teacherId}, 'session', ${sessionId}, 1) returning id`;
const adjustment = (statementId: string, branchId: string, teacherId: string, amount: number, correctsLineId: string | null = null) =>
  sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note, corrects_line_id)
      values (${A.id}, ${branchId}, ${statementId}, ${teacherId}, 'adjustment', ${amount}, 'Điều chỉnh (mẫu)', ${correctsLineId}) returning id`;
const approve = (id: string) => sql`update pay_statement set status = 'approved', version = version + 1 where id = ${id} returning status, approved_by`;

// ===== AC6: who reads what =========================================================================

describe("pay and waiting list visibility per role (AC2, AC4, AC6; roles.md)", () => {
  it("the seed has rows in every table at both branches, and the owner reads all of them", async () => {
    const r = await inRollback(ctx("owner"), seen);
    expect(r).toEqual(expected([B1, B2], { waiting: true }));
    expect(r.statements).toHaveLength(6);
  });

  it("accountant and HR read the pay of their branches, drafts included; HR reads no waiting list", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, Seen> = {};
      for (const [k, c] of [
        ["accountant", ctx("accountant")],
        ["accountantB2", ctx("accountant", [B2])],
        ["hr", ctx("hr")],
        ["hrB1", ctx("hr", [B1])],
      ] as const) {
        await as(tx, c);
        out[k] = await seen(tx);
      }
      return out;
    });
    expect(r.accountant).toEqual(expected([B1, B2], { waiting: true }));
    expect(r.accountantB2).toEqual(expected([B2], { waiting: true }));
    expect(r.hr).toEqual(expected([B1, B2]));
    expect(r.hrB1).toEqual(expected([B1]));
  });

  it("a branch manager reads only their branch's rates, statements and lines (drafts included)", async () => {
    const r = await inRollback(ctx("branch_manager"), seen); // branch 1 only
    expect(r).toEqual(expected([B1], { waiting: true }));
    // Teacher 1 works at both branches: the branch manager of branch 1 never sees their branch-2 pay.
    expect(r.statements).not.toContain(S1_T1_B2);
    expect(r.lines).not.toContain(lineOf(S1_T1_B2));
  });

  it("a teacher reads only their own rates and their own APPROVED statements and lines", async () => {
    const r = await inRollback(ctx("teacher"), seen);
    expect(r).toEqual(expected([B1, B2], { teacher: T1 }));
    expect(r.statements).toEqual([S1_T1_B1, S1_T1_B2].sort());
    expect(r.statements).not.toContain(S2_T1_B1); // their own draft
    expect(r.statements).not.toContain(S1_T2_B1); // another teacher's approved statement
    expect(r.lines).not.toContain(lineOf(S2_T1_B1));
    expect(r.rates).toEqual([rateOf(T1, B1).id, rateOf(T1, B2).id].sort());
  });

  it("sales, the portal (anonymous), the system actor and another center read no pay row", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const sales = await seen(tx);
      await as(tx, ANON);
      const anon = await seen(tx);
      await as(tx, SYSTEM);
      const system = await seen(tx);
      await as(tx, OWNER_B);
      const otherCenter = await seen(tx);
      return { sales, anon, system, otherCenter };
    });
    expect(r.sales).toEqual({ ...NONE, waiting: expected([B2], { waiting: true }).waiting });
    expect(r.anon).toEqual(NONE);
    expect(r.system).toEqual(NONE);
    expect(r.otherCenter).toEqual(NONE);
  });

  it("a teacher never reads another teacher's pay, by id or by listing; another teacher login sees only their own", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // A second teacher login, linked to teacher 2 (branch 1).
      const [u] = await rows<{ id: string }>(
        tx,
        sql`insert into app_user (tenant_id, email, full_name, role) values (${A.id}, 'giaovien2@mau-a.example', 'Giáo Viên Hai Mẫu (Mẫu)', 'teacher') returning id`,
      );
      await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${u.id}, ${B1})`);
      await tx.execute(sql`update teacher set app_user_id = ${u.id} where id = ${T2}`);
      await as(tx, ctx("teacher"));
      const t1ById = await rows(tx, sql`select 1 from pay_statement where id in (${list([S1_T2_B1, S1_T3_B2])})`);
      const t1Rates = await rows(tx, sql`select 1 from pay_rate where teacher_id <> ${T1}`);
      const t1Lines = await rows(tx, sql`select 1 from pay_statement_line where teacher_id <> ${T1}`);
      await as(tx, { tenantId: A.id, userId: u.id, role: "teacher", branchIds: [B1] });
      const t2 = await seen(tx);
      // Deactivated: app_current_teacher_id() is NULL, so nothing is own any more.
      await as(tx, ctx("owner"));
      await tx.execute(sql`update teacher set is_active = false where id = ${T2}`);
      await as(tx, { tenantId: A.id, userId: u.id, role: "teacher", branchIds: [B1] });
      const inactive = await seen(tx);
      return { t1ById, t1Rates, t1Lines, t2, inactive };
    });
    expect(r.t1ById).toEqual([]);
    expect(r.t1Rates).toEqual([]);
    expect(r.t1Lines).toEqual([]);
    expect(r.t2).toEqual(expected([B1], { teacher: T2 }));
    expect(r.t2.statements).toEqual([S1_T2_B1]);
    expect(r.inactive).toEqual({ ...NONE, periods: [...SEEDED.periods].sort() });
  });

  it("can() and the pay helpers agree for every seeded role and branch (map.ts teacher_pay)", async () => {
    const roles = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"] as const;
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, unknown> = {};
      const disagree: unknown[] = [];
      // can() names the subject by login (teacher.app_user_id); the database by teacher profile.
      const loginOf = (teacherId: string) => A.records.schedule.teachers.find((t) => t.id === teacherId)!.appUserId;
      for (const role of roles) {
        const rc = ctx(role);
        await as(tx, rc);
        const c = rc as PermissionContext;
        for (const b of [B1, B2]) {
          const [x] = await rows<{ other: boolean; own: boolean; write: boolean }>(
            tx,
            sql`select app_can_read_pay(${b}::uuid, ${T3}::uuid) as other, app_can_read_pay(${b}::uuid, ${T1}::uuid) as own,
                       app_can_write_pay(${b}::uuid) as write`,
          );
          out[`${role}@${b === B1 ? 1 : 2}`] = x;
          const app = {
            other: can(c, "read", "teacher_pay", b, { subjectUserId: loginOf(T3) }),
            own: can(c, "read", "teacher_pay", b, { subjectUserId: loginOf(T1) }),
            write: can(c, "write", "teacher_pay", b),
          };
          if (JSON.stringify(app) !== JSON.stringify(x)) disagree.push({ role, b, app, db: x });
        }
      }
      return { out, disagree };
    });
    expect(r.disagree).toEqual([]);
    const all = { other: true, own: true, write: false };
    expect(r.out).toEqual({
      "owner@1": { ...all, write: true },
      "owner@2": { ...all, write: true },
      "branch_manager@1": all,
      "branch_manager@2": { other: false, own: false, write: false }, // not their branch
      "accountant@1": { ...all, write: true },
      "accountant@2": { ...all, write: true },
      "hr@1": { ...all, write: true },
      "hr@2": { ...all, write: true },
      "sales@1": { other: false, own: false, write: false },
      "sales@2": { other: false, own: false, write: false },
      "teacher@1": { other: false, own: true, write: false }, // T1 is the teacher login's profile
      "teacher@2": { other: false, own: true, write: false },
    });
  });
});

// ===== AC3: own statements from a former branch ===================================================

describe("a teacher's own approved statements from a branch no longer theirs (AC3, defaults row 210)", () => {
  it("the app role shows only current branches; app_my_pay_statements / _lines return every branch, own and approved only", async () => {
    const r = await inRollback(ctx("teacher", [B1]), async (tx) => {
      const appRole = await seen(tx); // branch 2 left: its rows are not readable directly
      const mine = await rows<{ statement_id: string; branch_id: string; line_count: number; total_vnd: string }>(
        tx,
        sql`select statement_id, branch_id, line_count, total_vnd::text from app_my_pay_statements() order by branch_id`,
      );
      const lines = await rows<{ line_id: string; branch_id: string }>(
        tx,
        sql`select line_id, branch_id from app_my_pay_statement_lines(${PERIOD1}::uuid) order by branch_id`,
      );
      const draftPeriod = await rows(tx, sql`select * from app_my_pay_statement_lines(${PERIOD2}::uuid)`);
      return { appRole, mine, lines, draftPeriod };
    });
    expect(r.appRole.statements).toEqual([S1_T1_B1]);
    expect(r.appRole.lines).toEqual([lineOf(S1_T1_B1)]);
    expect(r.mine.map((x) => x.statement_id)).toEqual([S1_T1_B1, S1_T1_B2]);
    const amount = (s: string) => String(P.lines.find((l) => l.statementId === s)!.amountVnd);
    expect(r.mine.map((x) => [x.line_count, x.total_vnd])).toEqual([
      [1, amount(S1_T1_B1)],
      [1, amount(S1_T1_B2)],
    ]);
    expect(r.lines.map((x) => x.line_id)).toEqual([lineOf(S1_T1_B1), lineOf(S1_T1_B2)]);
    expect(r.draftPeriod).toEqual([]); // their own draft (2020-02) is not returned
  });

  it("the definers refuse everyone but a signed-in teacher with a profile", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, PgFailure> = {};
      for (const [k, c] of [
        ["owner", ctx("owner")],
        ["hr", ctx("hr")],
        ["sales", ctx("sales")],
        ["anonymous", ANON],
        ["system", SYSTEM],
      ] as const) {
        await as(tx, c);
        out[k] = await fails(tx, sql`select * from app_my_pay_statements()`);
        out[`${k}Lines`] = await fails(tx, sql`select * from app_my_pay_statement_lines(${PERIOD1}::uuid)`);
      }
      return out;
    });
    for (const v of Object.values(r)) expect(v).toMatchObject({ code: "42501", constraint: "pay_own_teacher_only" });
  });

  it("the definers are SECURITY DEFINER with a pinned search_path, executable by the app role only", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ proname: string; definer: boolean; config: string[]; pub: boolean; app: boolean }>(
        tx,
        sql`select p.proname, p.prosecdef as definer, p.proconfig as config,
                   has_function_privilege('public', p.oid, 'execute') as pub,
                   has_function_privilege('iem_app', p.oid, 'execute') as app
              from pg_proc p where p.proname in ('app_my_pay_statements', 'app_my_pay_statement_lines') order by 1`,
      ),
    );
    expect(r).toHaveLength(2);
    for (const f of r) {
      expect(f).toMatchObject({ definer: true, pub: false, app: true });
      expect(f.config).toContain("search_path=pg_catalog, public, pg_temp");
    }
  });
});

// ===== Writes: who may =============================================================================

describe("pay writes: owner, accountant and HR of the branch only (AC1, AC2, AC6)", () => {
  const newRate = (branchId: string, teacherId: string, day = "2027-01-01") =>
    sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
        values (${A.id}, ${branchId}, ${teacherId}, 'per_session', 300000, ${day}) returning id, created_by`;

  it("owner, accountant and HR add a rate (created_by stamped); a center-wide rate is one row per branch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, unknown> = {};
      for (const [i, role] of (["owner", "accountant", "hr"] as const).entries()) {
        await as(tx, ctx(role));
        const made = [];
        for (const b of [B1, B2]) made.push((await rows<{ created_by: string }>(tx, newRate(b, T1, `2027-0${i + 1}-01`)))[0].created_by);
        out[role] = made;
      }
      return out;
    });
    expect(r).toEqual({ owner: [user("owner"), user("owner")], accountant: [user("accountant"), user("accountant")], hr: [user("hr"), user("hr")] });
  });

  it("a teacher cannot write their own pay: no insert, update, delete or approval", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => ({
      insertRate: await fails(tx, newRate(B1, T1)),
      updateRate: await rows(tx, sql`update pay_rate set amount_vnd = 999999 where teacher_id = ${T1} returning 1`),
      deleteRate: await rows(tx, sql`delete from pay_rate where teacher_id = ${T1} returning 1`),
      insertStatement: await fails(tx, sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${B1}, ${PERIOD2}, ${T1})`),
      approveOwnDraft: await rows(tx, approve(S2_T1_B1)),
      insertLine: await fails(tx, adjustment(S2_T1_B1, B1, T1, 5_000_000)),
      deleteLine: await rows(tx, sql`delete from pay_statement_line where teacher_id = ${T1} returning 1`),
      insertPeriod: await fails(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2030-01-01', '2030-01-31')`),
      updatePeriod: await rows(tx, sql`update payroll_period set status = 'in_review' returning 1`),
    }));
    for (const k of ["insertRate", "insertStatement", "insertLine", "insertPeriod"] as const) {
      expect(r[k], k).toMatchObject({ code: "42501" });
      expect(r[k].message, k).toMatch(RLS);
    }
    expect(r.updateRate).toEqual([]);
    expect(r.deleteRate).toEqual([]);
    expect(r.approveOwnDraft).toEqual([]);
    expect(r.deleteLine).toEqual([]);
    expect(r.updatePeriod).toEqual([]);
  });

  it("a branch manager reads but never writes pay rows of their branch", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => ({
      insertRate: await fails(tx, newRate(B1, T2)),
      updateRate: await rows(tx, sql`update pay_rate set amount_vnd = 1 returning 1`),
      deleteRate: await rows(tx, sql`delete from pay_rate returning 1`),
      insertStatement: await fails(tx, sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${B1}, ${PERIOD2}, ${T2})`),
      approve: await rows(tx, approve(S2_T1_B1)),
      discard: await rows(tx, sql`delete from pay_statement where id = ${S2_T1_B1} returning 1`),
      insertLine: await fails(tx, adjustment(S2_T1_B1, B1, T1, 100_000)),
      deleteLine: await rows(tx, sql`delete from pay_statement_line returning 1`),
      insertPeriod: await fails(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2030-01-01', '2030-01-31')`),
    }));
    for (const k of ["insertRate", "insertStatement", "insertLine", "insertPeriod"] as const) expect(r[k], k).toMatchObject({ code: "42501" });
    for (const k of ["updateRate", "deleteRate", "approve", "discard", "deleteLine"] as const) expect(r[k], k).toEqual([]);
  });

  it("sales and the system actor write nothing; a branch-limited writer writes nothing at the other branch", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const sales = await fails(tx, newRate(B2, T3));
      await as(tx, SYSTEM);
      const system = await fails(tx, newRate(B2, T3));
      await as(tx, ctx("hr", [B1]));
      const hrOther = await fails(tx, newRate(B2, T3));
      const hrOtherUpdate = await rows(tx, sql`update pay_rate set amount_vnd = 1 where branch_id = ${B2} returning 1`);
      const hrOtherLine = await fails(tx, adjustment(S2_T3_B2, B2, T3, 100_000));
      const hrOtherApprove = await rows(tx, approve(S2_T3_B2));
      const hrOtherDiscard = await rows(tx, sql`delete from pay_statement where branch_id = ${B2} returning 1`);
      // A line at branch 1 on a branch-2 statement: refused by the composite foreign key, even for the owner.
      await as(tx, ctx("owner"));
      const crossBranchLine = await fails(tx, adjustment(S2_T3_B2, B1, T3, 100_000));
      return { sales, system, hrOther, hrOtherUpdate, hrOtherLine, hrOtherApprove, hrOtherDiscard, crossBranchLine };
    });
    for (const k of ["sales", "system", "hrOther"] as const) expect(r[k].message, k).toMatch(RLS);
    expect(r.hrOtherLine).toMatchObject({ code: "42501" });
    expect(r.hrOtherUpdate).toEqual([]);
    expect(r.hrOtherApprove).toEqual([]);
    expect(r.hrOtherDiscard).toEqual([]);
    expect(r.crossBranchLine).toMatchObject({ code: "23503", constraint: "pay_statement_line_statement_fk" });
  });

  it("another center: no insert into it, no reference to its teacher, statement or period", async () => {
    const teacherB = B.records.schedule.teachers[0].id;
    const r = await inRollback(ctx("owner"), async (tx) => ({
      otherTenant: await fails(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
            values (${B.id}, ${B.branches[0].id}, ${teacherB}, 'per_session', 1, '2027-01-01')`,
      ),
      otherTeacher: await fails(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
            values (${A.id}, ${B1}, ${teacherB}, 'per_session', 1, '2027-01-01')`,
      ),
      otherPeriod: await fails(
        tx,
        sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${B1}, ${B.records.pay.periods[1].id}, ${T1})`,
      ),
      otherLine: await fails(tx, adjustment(B.records.pay.statements[4].id, B1, T1, 1)),
      bRows: await rows(tx, sql`select 1 from pay_statement where id in (${list(B.records.pay.statements.map((s) => s.id))})`),
    }));
    expect(r.otherTenant.message).toMatch(RLS);
    expect(r.otherTeacher).toMatchObject({ code: "23503", constraint: "pay_rate_teacher_fk" });
    expect(r.otherPeriod).toMatchObject({ code: "23503", constraint: "pay_statement_period_fk" });
    expect(r.otherLine).toMatchObject({ code: "23503" });
    expect(r.bRows).toEqual([]);
  });

  it("grants: no UPDATE on lines; statements and periods change only their status; rates never change teacher, branch or scope", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ t: string; c: string; u: boolean }>(
        tx,
        sql`select c.table_name::text as t, c.column_name::text as c, has_column_privilege('iem_app', c.table_name::regclass, c.column_name, 'UPDATE') as u
              from information_schema.columns c
             where c.table_schema = 'public' and c.table_name in ('pay_rate', 'payroll_period', 'pay_statement', 'pay_statement_line', 'waiting_list_entry')
             order by 1, 2`,
      ),
    );
    const updatable = (t: string) => r.filter((x) => x.t === t && x.u).map((x) => x.c).sort();
    expect(updatable("pay_statement_line")).toEqual([]);
    expect(updatable("pay_statement")).toEqual(["status", "updated_at", "version"]);
    expect(updatable("payroll_period")).toEqual(["status", "updated_at", "version"]);
    expect(updatable("pay_rate")).toEqual(["amount_vnd", "effective_from", "unit", "updated_at", "version"]);
    expect(updatable("waiting_list_entry")).toEqual(["note", "offered_at", "status", "updated_at", "version"]); // offered_at: 0122 (#145)
  });
});

// ===== Statements, lines and periods ==============================================================

describe("statements from taught sessions (#142 contract)", () => {
  it("a taught session of the teacher (also as substitute) in the period, with its rate copied, is accepted once", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await novemberPeriod(tx);
      const st = await statement(tx, period, B1, T1);
      const [first, second] = await sessions(tx, B1, T1, "taught");
      const rate = rateOf(T1, B1);
      const [line] = await rows<{ id: string }>(tx, sessionLine(st, B1, T1, first, rate));
      const twice = await fails(tx, sessionLine(st, B1, T1, first, rate));
      // A substituted session counts for the substitute (defaults row 40): teacher 1 covers one of teacher 2's.
      const [sub] = await rows<{ id: string }>(
        tx,
        sql`select id from class_session where branch_id = ${B1} and substitute_teacher_id = ${T1} and status = 'taught' order by id limit 1`,
      );
      const subLine = sub ? await rows(tx, sessionLine(st, B1, T1, sub.id, rate)) : [];
      const [stored] = await rows<{ created_by: string; amount_vnd: string }>(tx, sql`select created_by, amount_vnd::text from pay_statement_line where id = ${line.id}`);
      return { line, second, twice, sub, subLine, stored };
    });
    expect(r.line.id).toBeTruthy();
    expect(r.twice).toMatchObject({ code: "23505", constraint: "pay_statement_line_tenant_session_key" });
    expect(r.sub).toBeTruthy();
    expect(r.subLine).toHaveLength(1);
    expect(r.stored).toEqual({ created_by: user("hr"), amount_vnd: "250000" });
  });

  it("refuses untaught sessions, another teacher's session, a session outside the period, a wrong or later rate", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const period = await novemberPeriod(tx);
      const st = await statement(tx, period, B1, T1);
      const rate = rateOf(T1, B1);
      const [taught] = await sessions(tx, B1, T1, "taught");
      const [scheduled] = await sessions(tx, B1, T1, "scheduled"); // also outside November when it is in December
      const [otherTeacher] = await sessions(tx, B1, T2, "taught");
      // A January 2020 statement for a November 2026 session.
      const oldSt = await statement(tx, PERIOD2, B1, T2);
      const [lateRate] = await rows<{ id: string }>(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
            values (${A.id}, ${B1}, ${T1}, 'per_hour', 400000, '2026-12-15') returning id`,
      );
      return {
        untaught: await fails(tx, sessionLine(st, B1, T1, scheduled, rate)),
        other: await fails(tx, sessionLine(st, B1, T1, otherTeacher, rate)),
        outside: await fails(tx, sessionLine(oldSt, B1, T2, otherTeacher, rateOf(T2, B1))),
        mismatch: await fails(tx, sessionLine(st, B1, T1, taught, { ...rate, amountVnd: rate.amountVnd + 1 })),
        notEffective: await fails(tx, sessionLine(st, B1, T1, taught, { id: lateRate.id, unit: "per_hour", amountVnd: 400000 })),
        otherTeachersRate: await fails(tx, sessionLine(st, B1, T1, taught, rateOf(T2, B1))),
      };
    });
    expect(r.untaught).toMatchObject({ code: "23514", constraint: "pay_statement_line_untaught" });
    expect(r.other).toMatchObject({ code: "23514", constraint: "pay_statement_line_teacher" });
    expect(r.outside).toMatchObject({ code: "23514", constraint: "pay_statement_line_period" });
    expect(r.mismatch).toMatchObject({ code: "23514", constraint: "pay_statement_line_rate_mismatch" });
    expect(r.notEffective).toMatchObject({ code: "23514", constraint: "pay_statement_line_rate_not_effective" });
    expect(r.otherTeachersRate).toMatchObject({ code: "23503", constraint: "pay_statement_line_pay_rate_fk" });
  });

  it("an unpriced line blocks approval (#142 AC2); a rate changed after the line blocks it too; then approval stamps who", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await novemberPeriod(tx);
      const st = await statement(tx, period, B1, T1);
      const [s1, s2] = await sessions(tx, B1, T1, "taught");
      const [unpriced] = await rows<{ id: string }>(tx, sessionLine(st, B1, T1, s1, null));
      const blockedUnpriced = await fails(tx, approve(st));
      await tx.execute(sql`delete from pay_statement_line where id = ${unpriced.id}`);
      // A rate of its own, so the seeded rate's history stays as it is.
      const [own] = await rows<{ id: string }>(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from, level)
            values (${A.id}, ${B1}, ${T1}, 'per_session', 260000, '2026-01-01', 'Starters') returning id`,
      );
      await tx.execute(sessionLine(st, B1, T1, s2, { id: own.id, unit: "per_session", amountVnd: 260000 }));
      await tx.execute(sql`update pay_rate set amount_vnd = 270000 where id = ${own.id}`); // allowed: only a draft uses it
      const blockedStale = await fails(tx, approve(st));
      await tx.execute(sql`update pay_rate set amount_vnd = 260000 where id = ${own.id}`);
      const approved = await rows<{ status: string; approved_by: string }>(tx, approve(st));
      // Now an approved statement uses the rate: it is locked.
      const locked = await fails(tx, sql`update pay_rate set amount_vnd = 280000 where id = ${own.id}`);
      const scope = await fails(tx, sql`update pay_rate set teacher_id = ${T2} where id = ${own.id}`);
      const removed = await fails(tx, sql`delete from pay_rate where id = ${own.id}`);
      return { blockedUnpriced, blockedStale, approved, locked, scope, removed };
    });
    expect(r.blockedUnpriced).toMatchObject({ code: "23514", constraint: "pay_statement_unpriced" });
    expect(r.blockedStale).toMatchObject({ code: "23514", constraint: "pay_statement_rate_stale" });
    expect(r.approved).toEqual([{ status: "approved", approved_by: user("hr") }]);
    expect(r.locked).toMatchObject({ code: "23514", constraint: "pay_rate_locked" });
    expect(r.scope).toMatchObject({ code: "42501" }); // no UPDATE grant on teacher_id
    expect(r.removed).toMatchObject({ code: "23503", constraint: "pay_statement_line_pay_rate_fk" });
  });

  it("a draft can be discarded with its lines; statements never move to another period, branch or teacher", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const lineId = lineOf(S2_T1_B1);
      const discarded = await rows(tx, sql`delete from pay_statement where id = ${S2_T1_B1} returning 1`);
      const lineGone = await rows(tx, sql`select 1 from pay_statement_line where id = ${lineId}`);
      const move = await fails(tx, sql`update pay_statement set period_id = ${PERIOD1} where id = ${S2_T3_B2}`);
      return { discarded, lineGone, move };
    });
    expect(r.discarded).toHaveLength(1);
    expect(r.lineGone).toEqual([]);
    expect(r.move).toMatchObject({ code: "42501" }); // no UPDATE grant on period_id
  });
});

// ===== Review fixes: approval re-checks sessions; amounts follow quantity x rate ===================

describe("approval re-checks each session; amounts follow quantity x rate and the rounding rule (#116 review)", () => {
  it("a session that changed teacher, substitute, status or day after its line was built blocks approval (pay_statement_session_stale)", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await novemberPeriod(tx);
      const st = await statement(tx, period, B1, T1);
      const [s1] = await sessions(tx, B1, T1, "taught");
      await tx.execute(sessionLine(st, B1, T1, s1, rateOf(T1, B1)));
      const [before] = await rows<{ teacher_id: string; substitute_teacher_id: string | null; starts_at: string; ends_at: string }>(
        tx,
        sql`select teacher_id, substitute_teacher_id, starts_at::text, ends_at::text from class_session where id = ${s1}`,
      );
      const out: Record<string, PgFailure | unknown> = {};
      // The reviewer's repro: the line is built for T1, then T2 is set as substitute, then approval.
      await as(tx, ctx("owner"));
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2} where id = ${s1}`);
      await as(tx, ctx("hr"));
      out.substitute = await fails(tx, approve(st));
      // Set back from taught.
      await as(tx, ctx("owner"));
      await tx.execute(sql`update class_session set substitute_teacher_id = ${before.substitute_teacher_id} where id = ${s1}`);
      await tx.execute(sql`update class_session set status = 'scheduled', taught_at = null where id = ${s1}`);
      await as(tx, ctx("hr"));
      out.untaught = await fails(tx, approve(st));
      // Moved to a day outside the period (one month earlier, still taught).
      await as(tx, ctx("owner"));
      await tx.execute(sql`update class_session set status = 'taught' where id = ${s1}`);
      await tx.execute(
        sql`update class_session set starts_at = starts_at - interval '35 days', ends_at = ends_at - interval '35 days',
                   taught_at = ends_at - interval '35 days' where id = ${s1}`,
      );
      await as(tx, ctx("hr"));
      out.moved = await fails(tx, approve(st));
      // Back as it was: approval goes through (as HR, and the owner's lock path is exercised below).
      await as(tx, ctx("owner"));
      await tx.execute(
        sql`update class_session set starts_at = ${before.starts_at}::timestamptz, ends_at = ${before.ends_at}::timestamptz,
                   taught_at = ${before.ends_at}::timestamptz where id = ${s1}`,
      );
      out.approved = await rows(tx, approve(st));
      return out;
    });
    expect(r.substitute).toMatchObject({ code: "23514", constraint: "pay_statement_session_stale" });
    expect(r.untaught).toMatchObject({ code: "23514", constraint: "pay_statement_session_stale" });
    expect(r.moved).toMatchObject({ code: "23514", constraint: "pay_statement_session_stale" });
    expect(r.approved).toEqual([{ status: "approved", approved_by: user("owner") }]);
  });

  it("a per-session line's amount is quantity x rate; an adjustment names no session", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await novemberPeriod(tx);
      const st = await statement(tx, period, B1, T1);
      const [s1] = await sessions(tx, B1, T1, "taught");
      const rate = rateOf(T1, B1);
      const wrong = (amount: number, quantity = 1) =>
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd)
            values (${A.id}, ${B1}, ${st}, ${T1}, 'session', ${s1}, ${rate.id}, ${rate.unit}, ${quantity}, ${rate.amountVnd}, ${amount})`;
      return {
        more: await fails(tx, wrong(rate.amountVnd + 1)),
        less: await fails(tx, wrong(0)),
        twoSessions: await fails(tx, wrong(rate.amountVnd, 2)),
        adjustmentWithSession: await fails(
          tx,
          sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, amount_vnd, note)
              values (${A.id}, ${B1}, ${st}, ${T1}, 'adjustment', ${s1}, 50000, 'Thưởng (mẫu)')`,
        ),
        right: await rows(tx, wrong(rate.amountVnd)),
      };
    });
    expect(r.more).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.less).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.twoSessions).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.adjustmentWithSession).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.right).toHaveLength(0); // no RETURNING; inserted
  });

  it("a per-hour line's amount is minutes x rate / 60 rounded by the center's rule (pay_statement_line_amount_rounding)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await novemberPeriod(tx);
      const st = await statement(tx, period, B1, T2);
      const [s1] = await sessions(tx, B1, T2, "taught");
      const [rate] = await rows<{ id: string }>(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
            values (${A.id}, ${B1}, ${T2}, 'per_hour', 100001, '2026-01-01') returning id`,
      );
      // A 7-minute session (an hourly line's quantity is the session's minutes): 7 x 100 001 / 60 = 11 666.78...
      await tx.execute(
        sql`update class_session set ends_at = starts_at + interval '7 minutes', taught_at = starts_at + interval '7 minutes' where id = ${s1}`,
      );
      const line = (amount: number) =>
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd)
            values (${A.id}, ${B1}, ${st}, ${T2}, 'session', ${s1}, ${rate.id}, 'per_hour', 7, 100001, ${amount}) returning id`;
      const clear = () => tx.execute(sql`delete from pay_statement_line where statement_id = ${st}`);
      const setting = (key: string, value: unknown) =>
        tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
      const out: Record<string, unknown> = {};
      out.truncated = await fails(tx, line(11666)); // default: whole đồng, nearest
      out.unrounded = await fails(tx, line(700007));
      out.nearest = (await rows(tx, line(11667))).length;
      await clear();
      await setting("money.rounding_unit_vnd", 1000);
      await setting("money.rounding_mode", "down");
      out.downWrong = await fails(tx, line(11667));
      out.down = (await rows(tx, line(11000))).length;
      await clear();
      await setting("money.rounding_mode", "up");
      out.up = (await rows(tx, line(12000))).length;
      await clear();
      await setting("money.rounding_mode", "sideways");
      out.brokenSetting = await fails(tx, line(12000));
      return out;
    });
    expect(r.truncated).toMatchObject({ code: "23514", constraint: "pay_statement_line_amount_rounding" });
    expect(r.unrounded).toMatchObject({ code: "23514", constraint: "pay_statement_line_amount_rounding" });
    expect(r.nearest).toBe(1);
    expect(r.downWrong).toMatchObject({ code: "23514", constraint: "pay_statement_line_amount_rounding" });
    expect(r.down).toBe(1);
    expect(r.up).toBe(1);
    expect(r.brokenSetting).toMatchObject({ code: "22023" });
  });

  it("a session line's quantity is tied to its session: 1 for per_session, the session's minutes for per_hour (#116 re-review B1)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await novemberPeriod(tx);
      const out: Record<string, unknown> = {};
      // Repro 1: a per-session line with quantity 5 (five times the pay for one session).
      const st1 = await statement(tx, period, B1, T1);
      const [s1] = await sessions(tx, B1, T1, "taught");
      const ps = rateOf(T1, B1);
      out.perSessionFive = await fails(
        tx,
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd)
            values (${A.id}, ${B1}, ${st1}, ${T1}, 'session', ${s1}, ${ps.id}, 'per_session', 5, ${ps.amountVnd}, ${5 * ps.amountVnd})`,
      );
      // Repro 2: a per-hour line with quantity 9000 on a 90-minute session.
      const st2 = await statement(tx, period, B1, T2);
      const [s2] = await sessions(tx, B1, T2, "taught");
      await tx.execute(
        sql`update class_session set ends_at = starts_at + interval '90 minutes', taught_at = starts_at + interval '90 minutes' where id = ${s2}`,
      );
      const ph = rateOf(T2, B1); // per_hour, 180 000
      const hourly = (minutes: number) =>
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd)
            values (${A.id}, ${B1}, ${st2}, ${T2}, 'session', ${s2}, ${ph.id}, 'per_hour', ${minutes}, ${ph.amountVnd},
                    ${(minutes * ph.amountVnd) / 60}) returning id`;
      out.hourly9000 = await fails(tx, hourly(9000));
      out.hourly60 = await fails(tx, hourly(60));
      out.hourly90 = (await rows(tx, hourly(90))).length;
      // Repro 3: the session is shortened to 30 minutes after the 90-minute line was built: approval
      // refuses until the line is rebuilt.
      await tx.execute(
        sql`update class_session set ends_at = starts_at + interval '30 minutes', taught_at = starts_at + interval '30 minutes' where id = ${s2}`,
      );
      out.shortened = await fails(tx, approve(st2));
      await tx.execute(sql`delete from pay_statement_line where statement_id = ${st2} and kind = 'session'`);
      await tx.execute(hourly(30));
      out.rebuilt = await rows(tx, approve(st2));
      return out;
    });
    expect(r.perSessionFive).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.hourly9000).toMatchObject({ code: "23514", constraint: "pay_statement_line_minutes" });
    expect(r.hourly60).toMatchObject({ code: "23514", constraint: "pay_statement_line_minutes" });
    expect(r.hourly90).toBe(1);
    expect(r.shortened).toMatchObject({ code: "23514", constraint: "pay_statement_session_stale" });
    expect(r.rebuilt).toEqual([{ status: "approved", approved_by: user("owner") }]);
  });

  it("an hourly line pays whole minutes: seconds of a session's length are dropped", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await novemberPeriod(tx);
      const st = await statement(tx, period, B1, T2);
      const [s] = await sessions(tx, B1, T2, "taught");
      await tx.execute(
        sql`update class_session set ends_at = starts_at + interval '45 minutes 59.5 seconds', taught_at = starts_at + interval '45 minutes' where id = ${s}`,
      );
      const ph = rateOf(T2, B1);
      const hourly = (minutes: number) =>
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd)
            values (${A.id}, ${B1}, ${st}, ${T2}, 'session', ${s}, ${ph.id}, 'per_hour', ${minutes}, ${ph.amountVnd},
                    ${(minutes * ph.amountVnd) / 60}) returning id`;
      return { up: await fails(tx, hourly(46)), down: (await rows(tx, hourly(45))).length };
    });
    expect(r.up).toMatchObject({ code: "23514", constraint: "pay_statement_line_minutes" });
    expect(r.down).toBe(1);
  });

  it("app_round_vnd agrees with roundVnd (src/lib/money/round-core.ts) for every unit and mode", async () => {
    const cases: [bigint, bigint][] = [
      [BigInt(0), BigInt(1)], [BigInt(10), BigInt(3)], [BigInt(20), BigInt(3)], [BigInt(1), BigInt(2)],
      [BigInt(2500), BigInt(1)], [BigInt(2499), BigInt(1)], [BigInt(700007), BigInt(60)], [BigInt(10_000_000), BigInt(3)],
      [BigInt(90) * BigInt(180_000), BigInt(60)], [BigInt(100_000) * BigInt(999_999_999_999), BigInt(60)], [BigInt(29), BigInt(60)], [BigInt(30), BigInt(60)],
    ];
    const units = [1, 100, 500, 1000] as const;
    const modes = ["nearest", "up", "down"] as const;
    const want: string[] = [];
    const parts: SQL[] = [];
    for (const [n, d] of cases)
      for (const unit of units)
        for (const mode of modes) {
          want.push(String(roundVnd(n, d, { unitVnd: unit, mode })));
          parts.push(sql`app_round_vnd(${n.toString()}::numeric, ${d.toString()}::numeric, ${unit}, ${mode})::text`);
        }
    const got = await inRollback(ctx("owner"), async (tx) => {
      const [row] = await rows<{ v: string[] }>(tx, sql`select array[${sql.join(parts, sql`, `)}] as v`);
      return {
        values: row.v,
        negative: await fails(tx, sql`select app_round_vnd(-1, 1, 1, 'nearest')`),
        zeroDenominator: await fails(tx, sql`select app_round_vnd(1, 0, 1, 'nearest')`),
        badMode: await fails(tx, sql`select app_round_vnd(1, 1, 1, 'half_even')`),
        nanNumerator: await fails(tx, sql`select app_round_vnd('NaN', 60, 1, 'nearest')`),
        nanDenominator: await fails(tx, sql`select app_round_vnd(1, 'NaN', 1, 'nearest')`),
        infiniteNumerator: await fails(tx, sql`select app_round_vnd('Infinity', 60, 1, 'down')`),
        nullIn: (await rows<{ v: string | null }>(tx, sql`select app_round_vnd(null, 1, 1, 'up') as v`))[0].v,
      };
    });
    expect(got.values).toEqual(want);
    expect(got.negative).toMatchObject({ code: "22023" });
    expect(got.zeroDenominator).toMatchObject({ code: "22023" });
    expect(got.badMode).toMatchObject({ code: "22023" });
    expect(got.nanNumerator).toMatchObject({ code: "22023" });
    expect(got.nanDenominator).toMatchObject({ code: "22023" });
    expect(got.infiniteNumerator).toMatchObject({ code: "22023" });
    expect(got.nullIn).toBeNull();
  });

  it("a rate is added only for a teacher who teaches at its branch (pay_rate_teacher_branch)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      // Teacher 2 teaches at branch 1 only, teacher 3 at branch 2 only.
      t2AtB2: await fails(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
            values (${A.id}, ${B2}, ${T2}, 'per_session', 300000, '2027-01-01')`,
      ),
      t3AtB1: await fails(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
            values (${A.id}, ${B1}, ${T3}, 'per_session', 300000, '2027-01-01')`,
      ),
    }));
    expect(r.t2AtB2).toMatchObject({ code: "23514", constraint: "pay_rate_teacher_branch" });
    expect(r.t3AtB1).toMatchObject({ code: "23514", constraint: "pay_rate_teacher_branch" });
  });

  it("period approval needs every ACTIVE branch: a closed branch the approver does not hold does not count", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const nov = await novemberPeriod(tx);
      await tx.execute(sql`update payroll_period set status = 'in_review' where id = ${nov}`);
      await as(tx, ctx("hr", [B1]));
      const whileOpen = await fails(tx, sql`update payroll_period set status = 'approved' where id = ${nov}`);
      await as(tx, ctx("owner"));
      // A draft left at branch 2 (the branch-closing flow should approve or discard it first).
      const left = await statement(tx, nov, B2, T3);
      await tx.execute(sql`update branch set status = 'closed' where id = ${B2}`);
      await as(tx, ctx("hr", [B1]));
      const [done] = await rows<{ status: string }>(tx, sql`update payroll_period set status = 'approved' where id = ${nov} returning status`);
      // The draft stays a draft in an approved period: it takes no new line and cannot be approved,
      // but it can be discarded.
      await as(tx, ctx("owner"));
      const addLine = await fails(tx, adjustment(left, B2, T3, 100_000));
      const approveLeft = await fails(tx, approve(left));
      const discard = await rows(tx, sql`delete from pay_statement where id = ${left} returning 1`);
      return { whileOpen, done, addLine, approveLeft, discard };
    });
    expect(r.whileOpen).toMatchObject({ code: "42501", constraint: "payroll_period_approve_scope" });
    expect(r.done).toEqual({ status: "approved" });
    expect(r.addLine).toMatchObject({ code: "55000", constraint: "pay_statement_period_locked" });
    expect(r.approveLeft).toMatchObject({ code: "55000", constraint: "pay_statement_period_locked" });
    expect(r.discard).toHaveLength(1);
  });
});

// ===== AC5: approved means locked ==================================================================

describe("approved statements and their lines never change; corrections go on a later period (AC5)", () => {
  it("nobody, not even the owner, changes or removes an approved statement or its lines", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({
      reopen: await fails(tx, sql`update pay_statement set status = 'draft' where id = ${S1_T1_B1}`),
      touch: await fails(tx, sql`update pay_statement set version = version + 1 where id = ${S1_T1_B1}`),
      deleteStatement: await rows(tx, sql`delete from pay_statement where id = ${S1_T1_B1} returning 1`),
      updateLine: await fails(tx, sql`update pay_statement_line set amount_vnd = 1 where id = ${lineOf(S1_T1_B1)}`),
      deleteLine: await rows(tx, sql`delete from pay_statement_line where id = ${lineOf(S1_T1_B1)} returning 1`),
      addLine: await fails(tx, adjustment(S1_T1_B1, B1, T1, 100_000)),
      reopenPeriod: await fails(tx, sql`update payroll_period set status = 'open' where id = ${PERIOD1}`),
      deletePeriod: await rows(tx, sql`delete from payroll_period where id = ${PERIOD1} returning 1`),
      newStatementInApproved: await fails(tx, sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${B2}, ${PERIOD1}, ${T3})`),
      stillThere: await rows(tx, sql`select status from pay_statement where id = ${S1_T1_B1}`),
    }));
    expect(r.reopen).toMatchObject({ code: "23514", constraint: "pay_statement_locked" });
    expect(r.touch).toMatchObject({ code: "23514", constraint: "pay_statement_locked" });
    expect(r.deleteStatement).toEqual([]); // the delete policy admits drafts only
    expect(r.updateLine).toMatchObject({ code: "42501" }); // no UPDATE grant at all
    expect(r.deleteLine).toEqual([]);
    expect(r.addLine).toMatchObject({ code: "23514", constraint: "pay_statement_line_locked" });
    expect(r.reopenPeriod).toMatchObject({ code: "23514", constraint: "payroll_period_locked" });
    expect(r.deletePeriod).toEqual([]);
    expect(r.newStatementInApproved).toMatchObject({ code: "55000", constraint: "pay_statement_period_locked" });
    expect(r.stillThere).toEqual([{ status: "approved" }]);
  });

  it("a correction is an adjustment on a later period's draft naming the approved line; never the other way round", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const [ok] = await rows<{ id: string }>(tx, adjustment(S2_T1_B1, B1, T1, -50_000, lineOf(S1_T1_B1)));
      const ofDraft = await fails(tx, adjustment(S2_T1_B1, B1, T1, -50_000, lineOf(S2_T1_B1)));
      const otherTeacher = await fails(tx, adjustment(S2_T1_B1, B1, T1, -50_000, lineOf(S1_T2_B1)));
      const otherBranch = await fails(tx, adjustment(S2_T1_B1, B1, T1, -50_000, lineOf(S1_T1_B2)));
      // A later approved line cannot be "corrected" from an earlier period: approve a November statement, then try from 2020-02.
      const nov = await novemberPeriod(tx);
      const novSt = await statement(tx, nov, B1, T1);
      const [novLine] = await rows<{ id: string }>(tx, adjustment(novSt, B1, T1, 10_000));
      await tx.execute(approve(novSt));
      const backwards = await fails(tx, adjustment(S2_T1_B1, B1, T1, -10_000, novLine.id));
      return { ok, ofDraft, otherTeacher, otherBranch, backwards };
    });
    expect(r.ok.id).toBeTruthy();
    expect(r.ofDraft).toMatchObject({ code: "23514", constraint: "pay_statement_line_correction" });
    expect(r.otherTeacher).toMatchObject({ code: "23503", constraint: "pay_statement_line_corrects_fk" });
    expect(r.otherBranch).toMatchObject({ code: "23503", constraint: "pay_statement_line_corrects_fk" });
    expect(r.backwards).toMatchObject({ code: "23514", constraint: "pay_statement_line_correction" });
  });

  it("adjustments need a note and a non-zero amount; session lines never carry a correction", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => ({
      noNote: await fails(
        tx,
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd)
            values (${A.id}, ${B1}, ${S2_T1_B1}, ${T1}, 'adjustment', 100000)`,
      ),
      zero: await fails(tx, adjustment(S2_T1_B1, B1, T1, 0)),
      blankNote: await fails(
        tx,
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
            values (${A.id}, ${B1}, ${S2_T1_B1}, ${T1}, 'adjustment', 100000, '  ')`,
      ),
    }));
    expect(r.noNote).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.zero).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.blankNote).toMatchObject({ code: "23514", constraint: "pay_statement_line_note_check" });
  });
});

describe("payroll periods", () => {
  it("never overlap; dates never change; approved only from review, by someone holding every branch, with no drafts left", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const nov = await novemberPeriod(tx);
      const overlap = await fails(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-15', '2026-12-14')`);
      const dates = await fails(tx, sql`update payroll_period set ends_on = '2026-11-29' where id = ${nov}`);
      const st = await statement(tx, nov, B2, T3);
      const fromOpen = await fails(tx, sql`update payroll_period set status = 'approved' where id = ${nov}`);
      await tx.execute(sql`update payroll_period set status = 'in_review' where id = ${nov}`);
      const withDraft = await fails(tx, sql`update payroll_period set status = 'approved' where id = ${nov}`);
      await tx.execute(approve(st));
      await as(tx, ctx("hr", [B1]));
      const scope = await fails(tx, sql`update payroll_period set status = 'approved' where id = ${nov}`);
      await as(tx, ctx("hr"));
      const [done] = await rows<{ status: string; approved_by: string }>(
        tx,
        sql`update payroll_period set status = 'approved' where id = ${nov} returning status, approved_by`,
      );
      const [{ created_by }] = await rows<{ created_by: string }>(tx, sql`select created_by from payroll_period where id = ${nov}`);
      return { overlap, dates, fromOpen, withDraft, scope, done, created_by };
    });
    expect(r.overlap).toMatchObject({ code: "23P01", constraint: "payroll_period_overlap" });
    expect(r.dates).toMatchObject({ code: "42501" }); // no UPDATE grant on the dates
    expect(r.fromOpen).toMatchObject({ code: "55000", constraint: "payroll_period_not_in_review" });
    expect(r.withDraft).toMatchObject({ code: "55000", constraint: "payroll_period_draft_statements" });
    expect(r.scope).toMatchObject({ code: "42501", constraint: "payroll_period_approve_scope" });
    expect(r.done).toEqual({ status: "approved", approved_by: user("hr") });
    expect(r.created_by).toBe(user("owner"));
  });

  it("an open period without statements may be deleted; one with statements may not", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const nov = await novemberPeriod(tx);
      const empty = await rows(tx, sql`delete from payroll_period where id = ${nov} returning 1`);
      const withStatements = await fails(tx, sql`delete from payroll_period where id = ${PERIOD2}`);
      return { empty, withStatements };
    });
    expect(r.empty).toHaveLength(1);
    expect(r.withStatements).toMatchObject({ code: "23503", constraint: "pay_statement_period_fk" });
  });
});

// ===== AC4: waiting lists ==========================================================================

describe("waiting_list_entry: branch-scoped student records (AC4)", () => {
  const W1 = P.waitingList[0];
  const W2 = P.waitingList[1];
  const classAt = (b: string) => A.records.schedule.classes.find((c) => c.branchId === b)!.id;
  const studentAt = (b: string, n = 1) => A.records.students.filter((s) => s.branchId === b && s.status !== "left")[n].id;
  const add = (b: string, studentId: string) =>
    sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id, note) values (${A.id}, ${b}, ${classAt(b)}, ${studentId}, 'Chờ (mẫu)')
        returning added_by, status`;

  it("sales add and change entries at their branch only; the accountant reads only; HR and teachers see none", async () => {
    const r = await inRollback(ctx("sales"), async (tx) => {
      const [added] = await rows<{ added_by: string; status: string }>(tx, add(B2, studentAt(B2)));
      const twice = await fails(tx, add(B2, studentAt(B2)));
      const otherBranch = await fails(tx, add(B1, studentAt(B1)));
      const hiddenStudent = await fails(
        tx,
        sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id) values (${A.id}, ${B2}, ${classAt(B2)}, ${studentAt(B1)})`,
      );
      const [placed] = await rows<{ status: string; changed: boolean }>(
        tx,
        sql`update waiting_list_entry set status = 'placed' where id = ${W2.id} returning status, status_changed_at is not null as changed`,
      );
      const moveClass = await fails(tx, sql`update waiting_list_entry set class_id = ${classAt(B2)} where id = ${W2.id}`);
      const otherUpdate = await rows(tx, sql`update waiting_list_entry set note = 'x' where id = ${W1.id} returning 1`);
      await as(tx, ctx("accountant"));
      const accountantReads = (await rows<{ id: string }>(tx, sql`select id from waiting_list_entry where id in (${list([W1.id, W2.id])})`)).length;
      const accountantAdds = await fails(tx, add(B1, studentAt(B1)));
      const accountantUpdates = await rows(tx, sql`update waiting_list_entry set note = 'x' returning 1`);
      const accountantDeletes = await rows(tx, sql`delete from waiting_list_entry returning 1`);
      const out: Record<string, number> = {};
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = (await rows(tx, sql`select 1 from waiting_list_entry`)).length;
        out[`${role}Adds`] = (await fails(tx, add(B1, studentAt(B1)))).code === "42501" ? 1 : 0;
      }
      return { added, twice, otherBranch, hiddenStudent, placed, moveClass, otherUpdate, accountantReads, accountantAdds, accountantUpdates, accountantDeletes, out };
    });
    expect(r.added).toEqual({ added_by: user("sales"), status: "waiting" });
    expect(r.twice).toMatchObject({ code: "23505", constraint: "waiting_list_entry_tenant_class_student_waiting_key" });
    expect(r.otherBranch).toMatchObject({ code: "42501" }); // the branch-1 student is not theirs either
    expect(r.hiddenStudent).toMatchObject({ code: "42501", constraint: "waiting_list_entry_student_hidden" });
    expect(r.placed).toEqual({ status: "placed", changed: true });
    expect(r.moveClass).toMatchObject({ code: "42501" }); // no UPDATE grant on class_id
    expect(r.otherUpdate).toEqual([]);
    expect(r.accountantReads).toBe(2);
    expect(r.accountantAdds).toMatchObject({ code: "42501" });
    expect(r.accountantUpdates).toEqual([]);
    expect(r.accountantDeletes).toEqual([]);
    expect(r.out).toEqual({ hr: 0, hrAdds: 1, teacher: 0, teacherAdds: 1 });
  });

  it("a branch manager manages their branch's list; a student of another center is refused", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const [added] = await rows<{ added_by: string }>(tx, add(B1, studentAt(B1)));
      const removed = await rows(tx, sql`delete from waiting_list_entry where id = ${W1.id} returning 1`);
      const otherCenter = await fails(
        tx,
        sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id) values (${A.id}, ${B1}, ${classAt(B1)}, ${B.records.students[0].id})`,
      );
      return { added, removed, otherCenter };
    });
    expect(r.added.added_by).toBe(user("branch_manager"));
    expect(r.removed).toHaveLength(1);
    expect(r.otherCenter).toMatchObject({ code: "42501", constraint: "waiting_list_entry_student_hidden" });
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0087 (drizzle/down/0087_pay_and_waiting_lists.sql)", () => {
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
      await tx<{ tables: number; fns: number; policies: number }[]>`
        select (select count(*)::int from pg_class where relname in ('pay_rate', 'payroll_period', 'pay_statement',
                  'pay_statement_line', 'waiting_list_entry') and relkind = 'r') as tables,
               (select count(*)::int from pg_proc where proname in ('app_can_read_pay', 'app_can_write_pay', 'app_can_read_own_pay',
                  'app_can_read_payroll_period', 'app_can_write_payroll_period', 'payroll_period_guard', 'pay_rate_guard',
                  'pay_statement_guard', 'pay_statement_line_guard', 'waiting_list_entry_guard', 'app_my_pay_statements',
                  'app_my_pay_statement_lines', 'app_round_vnd', 'app_vnd_rounding_unit', 'app_vnd_rounding_mode')) as fns,
               (select count(*)::int from pg_policies where tablename in ('pay_rate', 'payroll_period', 'pay_statement',
                  'pay_statement_line', 'waiting_list_entry')) as policies`
    )[0];

  it("refuses while pay or waiting list rows exist", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(DOWN_0087);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0087/);
  });

  it("drops the five tables, the guards, the helpers and the definers; the up file restores them", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0089); // newest first, as `pnpm db:rollback` would: 0089 (#141) returns the pay_rate row type
      await tx.unsafe(CLEAR_0087);
      await tx.unsafe(DOWN_0087);
      const down = await state(tx);
      await tx.unsafe(UP_0087);
      await tx.unsafe(REAPPLY_0089);
      // After the whole chain is back: 0155 (#161) adds payroll_period_owner_select and 0183 (#162) restricted_pay_owner_select on pay_statement to 0087's policies.
      const up = await state(tx);
      return { before, down, up };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ tables: 5, fns: 15, policies: 29 });
    expect(out.down).toEqual({ tables: 0, fns: 0, policies: 0 });
    expect(out.up).toEqual(out.before);
  });

  it("ROLLBACK_0087 clears and rolls back; ROLLBACK_0086 / ROLLBACK_0085 / ROLLBACK_0084 / ROLLBACK_0083 roll 0087 back first and REAPPLY_0086 / REAPPLY_0085 / REAPPLY_0084 / REAPPLY_0083 re-apply it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0087);
      const at0086 = await state(tx);
      await tx.unsafe(REAPPLY_0087);
      const again = await state(tx);
      await tx.unsafe(ROLLBACK_0086);
      const at0085 = await state(tx);
      const [{ n: subst }] = await tx<{ n: number }[]>`select count(*)::int as n from pg_class where relname = 'substitution'`;
      await tx.unsafe(REAPPLY_0086);
      const again1 = await state(tx);
      await tx.unsafe(ROLLBACK_0085);
      const at0084 = await state(tx);
      const [{ n: portal }] = await tx<{ n: number }[]>`select count(*)::int as n from pg_proc where proname = 'app_portal_student_attendance'`;
      await tx.unsafe(REAPPLY_0085);
      const again0 = await state(tx);
      await tx.unsafe(ROLLBACK_0084);
      const at0083 = await state(tx);
      const [{ n: fee }] = await tx<{ n: number }[]>`select count(*)::int as n from pg_trigger where tgname = 'enrolment_price_agreed_fee'`;
      await tx.unsafe(REAPPLY_0084);
      const again2 = await state(tx);
      await tx.unsafe(ROLLBACK_0083);
      const at0082 = await state(tx);
      const [{ fn }] = await tx<{ fn: string }[]>`select prosrc as fn from pg_proc where proname = 'app_commission_enrolment_kind'`;
      await tx.unsafe(REAPPLY_0083);
      return { before, at0086, again, at0085, subst, again1, at0084, portal, again0, at0083, fee, again2, at0082, fn, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0086).toEqual({ tables: 0, fns: 0, policies: 0 });
    expect(out.again).toEqual(out.before);
    expect(out.at0085).toEqual({ tables: 0, fns: 0, policies: 0 });
    expect(out.subst).toBe(0); // 0086's table: 0086 is rolled back too
    expect(out.again1).toEqual(out.before);
    expect(out.at0084).toEqual({ tables: 0, fns: 0, policies: 0 });
    expect(out.portal).toBe(0); // 0085's definer: 0085 is rolled back too
    expect(out.again0).toEqual(out.before);
    expect(out.at0083).toEqual({ tables: 0, fns: 0, policies: 0 });
    expect(out.fee).toBe(0); // 0084's commit check: 0084 is rolled back too
    expect(out.again2).toEqual(out.before);
    expect(out.at0082).toEqual({ tables: 0, fns: 0, policies: 0 });
    expect(out.fn).not.toMatch(/payment/); // 0055's function: 0083 is rolled back too
    expect(out.up).toEqual(out.before);
  });

  it("is chained newest first: ROLLBACK_0086 starts with ROLLBACK_0087 and REAPPLY_0086 ends with REAPPLY_0087", () => {
    expect(ROLLBACK_0086.startsWith(`${ROLLBACK_0087}\n`)).toBe(true);
    expect(REAPPLY_0086.endsWith(`\n${REAPPLY_0087}`)).toBe(true);
    expect(ROLLBACK_0085.startsWith(`${ROLLBACK_0086}\n`)).toBe(true);
    expect(REAPPLY_0085.endsWith(`\n${REAPPLY_0086}`)).toBe(true);
    expect(ROLLBACK_0085.startsWith(`${ROLLBACK_0087}\n`)).toBe(true);
    expect(REAPPLY_0085.endsWith(`\n${REAPPLY_0087}`)).toBe(true);
    expect(ROLLBACK_0084.startsWith(`${ROLLBACK_0085}\n`)).toBe(true);
    expect(REAPPLY_0084.endsWith(`\n${REAPPLY_0085}`)).toBe(true);
    expect(ROLLBACK_0084.startsWith(`${ROLLBACK_0087}\n`)).toBe(true);
    expect(REAPPLY_0084.endsWith(`\n${REAPPLY_0087}`)).toBe(true);
    expect(ROLLBACK_0083.startsWith(`${ROLLBACK_0084}\n`)).toBe(true);
    expect(REAPPLY_0083.endsWith(`\n${REAPPLY_0084}`)).toBe(true);
  });

});
