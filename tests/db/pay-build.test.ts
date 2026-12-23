// Pay statements calculated from sessions taught (issue #142, drizzle/0093_pay_statement_build.sql;
// defaults rows 8, 13, 33, 40, 64, 211, 212): app_pay_build_statements builds one draft per
// teacher and branch with one line per taught session (substitute sessions included), priced by
// app_pay_rate_pick, hourly lines rounded by the center's rule; unpriced sessions are flagged and
// block approval; recalculation rebuilds the session lines of drafts, keeps adjustments and never
// touches approved statements; cancelled and untaught sessions are left out; totals are the sum of
// the lines. Who may calculate (owner, accountant, HR of the branch), who reads the result, the
// statement and period audit actions (restricted as `pay`), and the rollback. Runs as the APP role
// (iem_app) against the seed (scripts/db/seed-data.mts): tenant A, November 2026 has taught
// sessions: branch 1 teacher 1 x7 (Starters, general 250 000 per session) plus one covered as a
// substitute (a B1 class), teacher 2 x7 (B1 level, 180 000 per hour, 90 minutes); branch 2
// teacher 1 x4 (general 250 000), teacher 3 x2 (a B2 class: teacher 3 has only a Starters course
// rate, so unpriced). One scheduled session each at branch 1 (teacher 1) and branch 2 (teacher 3).
// Every case rolls back.
import { sql, type SQL } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { AUDIT_RESTRICTED_ACTIONS } from "@/lib/audit/actions";
import { roundVnd } from "@/lib/money/round-core";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0087, ROLLBACK_0087 } from "./rollback-0087";
import { REAPPLY_0089, ROLLBACK_0089 } from "./rollback-0089";
import { REAPPLY_0090, ROLLBACK_0090 } from "./rollback-0090";
import { CLEAR_0092, DOWN_0092, REAPPLY_0092, ROLLBACK_0092, UP_0092 } from "./rollback-0092";
import { ACTIONS_0093, CLEAR_0093, DOWN_0093, REAPPLY_0093, ROLLBACK_0093, UP_0093 } from "./rollback-0093";
import { REAPPLY_0094, ROLLBACK_0094 } from "./rollback-0094";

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
const OWNER_B: RequestContext = {
  tenantId: B.id,
  userId: B.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: B.branches.map((b) => b.id),
};

const P = A.records.pay;
const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);
const [PERIOD1, PERIOD2] = P.periods.map((p) => p.id);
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

type Built = {
  statement_id: string;
  branch_id: string;
  teacher_id: string;
  outcome: "created" | "rebuilt" | "discarded" | "approved";
  session_line_count: number;
  unpriced_line_count: number;
  adjustment_line_count: number;
  unpaid_session_count: number;
  total_vnd: number;
  version: number;
};
const buildCall = (periodId: string, teacherId: string | null = null) =>
  sql`select statement_id, branch_id, teacher_id, outcome, session_line_count, unpriced_line_count, adjustment_line_count,
             unpaid_session_count, total_vnd::float8 as total_vnd, version
        from app_pay_build_statements(${periodId}::uuid, ${teacherId}::uuid)`;
const build = (tx: Tx, periodId: string, teacherId: string | null = null) => rows<Built>(tx, buildCall(periodId, teacherId));
/** A build's rows by "teacher@branch" (T1@B1 ...), for readable expectations. */
const NAMES: Record<string, string> = { [T1]: "T1", [T2]: "T2", [T3]: "T3", [B1]: "B1", [B2]: "B2" };
const key = (r: { teacher_id: string; branch_id: string }) => `${NAMES[r.teacher_id]}@${NAMES[r.branch_id]}`;
const byKey = (built: Built[]) => Object.fromEntries(built.map((r) => [key(r), r]));

type Line = {
  id: string;
  statement_id: string;
  teacher_id: string;
  branch_id: string;
  kind: string;
  class_session_id: string | null;
  pay_rate_id: string | null;
  unit: string | null;
  quantity: number | null;
  rate_vnd: number | null;
  amount_vnd: number | null;
};
/** The lines of a period the current context reads, by statement then session start. */
const linesOf = (tx: Tx, periodId: string) =>
  rows<Line>(
    tx,
    sql`select l.id, l.statement_id, l.teacher_id, l.branch_id, l.kind, l.class_session_id, l.pay_rate_id, l.unit, l.quantity,
               l.rate_vnd::float8 as rate_vnd, l.amount_vnd::float8 as amount_vnd
          from pay_statement_line l
          join pay_statement s on s.tenant_id = l.tenant_id and s.id = l.statement_id
          left join class_session cs on cs.tenant_id = l.tenant_id and cs.id = l.class_session_id
         where s.period_id = ${periodId}
         order by l.branch_id, l.teacher_id, l.kind, cs.starts_at, l.id`,
  );
/** As the owner (or HR / accountant): a November 2026 period. */
async function november(tx: Tx): Promise<string> {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-01', '2026-11-30') returning id`,
  );
  return p.id;
}
/** November 2026 sessions with a status (any teacher), as the current context reads them. */
async function novemberSessions(tx: Tx, status: string, where: SQL = sql`true`) {
  return rows<{ id: string; branch_id: string; taught_by: string; substitute: boolean; minutes: number }>(
    tx,
    sql`select id, branch_id, coalesce(substitute_teacher_id, teacher_id) as taught_by, substitute_teacher_id is not null as substitute,
               floor(extract(epoch from ends_at - starts_at) / 60)::int as minutes
          from class_session
         where status = ${status} and (starts_at at time zone ${TZ})::date between '2026-11-01' and '2026-11-30' and ${where}
         order by starts_at, id`,
  );
}
const approve = (id: string) => sql`update pay_statement set status = 'approved', version = version + 1 where id = ${id} returning status`;
const adjustment = (statementId: string, branchId: string, teacherId: string, amount: number) =>
  sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
      values (${A.id}, ${branchId}, ${statementId}, ${teacherId}, 'adjustment', ${amount}, 'Điều chỉnh (mẫu)') returning id`;
const setting = (tx: Tx, k: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${k}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const sum = (xs: (number | null)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);

// ===== AC1, AC4, AC5: the first calculation =====================================================

describe("app_pay_build_statements: the first calculation (#142 AC1, AC2, AC4, AC5)", () => {
  it("one draft per teacher and branch, one line per taught session (substitute sessions to the substitute), cancelled and untaught left out", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // A scheduled session at branch 1 is cancelled (planner), the other stays scheduled.
      const [toCancel] = await novemberSessions(tx, "scheduled", sql`branch_id = ${B1}`);
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${toCancel.id}`);
      await as(tx, ctx("hr"));
      const period = await november(tx);
      const built = await build(tx, period);
      const lines = await linesOf(tx, period);
      await as(tx, ctx("owner"));
      return {
        built,
        lines,
        taught: await novemberSessions(tx, "taught"),
        notTaught: [...(await novemberSessions(tx, "scheduled")), ...(await novemberSessions(tx, "cancelled"))],
        cancelled: toCancel.id,
      };
    });
    const b = byKey(r.built);
    expect(Object.keys(b).sort()).toEqual(["T1@B1", "T1@B2", "T2@B1", "T3@B2"]);
    expect(r.built.every((x) => x.outcome === "created" && x.version === 2 && x.adjustment_line_count === 0 && x.unpaid_session_count === 0)).toBe(true);
    expect([b["T1@B1"].session_line_count, b["T1@B2"].session_line_count, b["T2@B1"].session_line_count, b["T3@B2"].session_line_count]).toEqual([8, 4, 7, 2]);
    // Every taught session exactly once, on the statement of whoever taught it (row 40).
    expect(r.lines.map((l) => l.class_session_id).sort()).toEqual(r.taught.map((s) => s.id).sort());
    for (const s of r.taught) {
      const line = r.lines.find((l) => l.class_session_id === s.id)!;
      expect(line.teacher_id, s.id).toBe(s.taught_by);
      expect(line.branch_id, s.id).toBe(s.branch_id);
      expect(line.statement_id).toBe(r.built.find((x) => x.teacher_id === s.taught_by && x.branch_id === s.branch_id)!.statement_id);
    }
    const covered = r.taught.filter((s) => s.substitute);
    expect(covered).toHaveLength(1);
    expect(r.lines.find((l) => l.class_session_id === covered[0].id)!.teacher_id).toBe(T1);
    // Cancelled and scheduled sessions are not paid (AC4).
    expect(r.notTaught.map((s) => s.id)).toContain(r.cancelled);
    for (const s of r.notTaught) expect(r.lines.some((l) => l.class_session_id === s.id)).toBe(false);
  });

  it("prices by the pick: per session = the rate, per hour = whole minutes x rate / 60; no rate = an unpriced line; totals = sum of lines", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const period = await november(tx);
      const built = await build(tx, period);
      return { built, lines: await linesOf(tx, period) };
    });
    const b = byKey(r.built);
    const of = (k: string) => r.lines.filter((l) => l.statement_id === b[k].statement_id);
    for (const k of ["T1@B1", "T1@B2"]) {
      const rate = rateOf(T1, k.endsWith("B1") ? B1 : B2);
      for (const l of of(k)) expect(l).toMatchObject({ kind: "session", pay_rate_id: rate.id, unit: "per_session", quantity: 1, rate_vnd: 250_000, amount_vnd: 250_000 });
    }
    const hourly = rateOf(T2, B1);
    for (const l of of("T2@B1")) {
      expect(l).toMatchObject({ pay_rate_id: hourly.id, unit: "per_hour", quantity: 90, rate_vnd: 180_000 });
      expect(l.amount_vnd).toBe(roundVnd(BigInt(90 * 180_000), BigInt(60), { unitVnd: 1, mode: "nearest" }));
    }
    for (const l of of("T3@B2")) expect(l).toMatchObject({ pay_rate_id: null, unit: null, rate_vnd: null, amount_vnd: null, quantity: 1 });
    expect(b["T3@B2"]).toMatchObject({ unpriced_line_count: 2, total_vnd: 0 });
    for (const k of Object.keys(b)) expect(b[k].total_vnd, k).toBe(sum(of(k).map((l) => l.amount_vnd)));
    expect([b["T1@B1"].total_vnd, b["T2@B1"].total_vnd, b["T1@B2"].total_vnd]).toEqual([2_000_000, 7 * 270_000, 1_000_000]);
  });

  it("hourly amounts use the center's rounding rule (row 33), the same as roundVnd", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, "money.rounding_unit_vnd", 1000);
      await setting(tx, "money.rounding_mode", "up");
      await as(tx, ctx("hr"));
      // A later B1-level rate for teacher 2: 90 x 100 001 / 60 = 150 001.5 đ.
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, level, effective_from)
                           values (${A.id}, ${B1}, ${T2}, 'per_hour', 100001, 'B1', '2026-10-01')`);
      const period = await november(tx);
      const built = await build(tx, period, T2);
      return { built, lines: await linesOf(tx, period) };
    });
    const want = roundVnd(BigInt(90 * 100_001), BigInt(60), { unitVnd: 1000, mode: "up" });
    expect(want).toBe(151_000);
    expect(r.lines).toHaveLength(7);
    for (const l of r.lines) expect(l).toMatchObject({ unit: "per_hour", quantity: 90, rate_vnd: 100_001, amount_vnd: want });
    expect(r.built).toEqual([expect.objectContaining({ teacher_id: T2, branch_id: B1, outcome: "created", total_vnd: 7 * want })]);
  });

  it("the month is the tenant's local month: 2026-11-30 17:30Z (1 Dec local) is left out, 2026-10-31 17:30Z (1 Nov local) is in", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [late, early] = await novemberSessions(tx, "taught", sql`branch_id = ${B1} and teacher_id = ${T1} and substitute_teacher_id is null`);
      // Keep each session's length; taught_at at the new end (class_session_taught_at_check).
      const move = (id: string, startsAt: string) =>
        tx.execute(sql`update class_session
                          set ends_at = ${startsAt}::timestamptz + (ends_at - starts_at),
                              taught_at = ${startsAt}::timestamptz + (ends_at - starts_at),
                              starts_at = ${startsAt}::timestamptz
                        where id = ${id}`);
      await move(late.id, "2026-11-30T17:30:00Z");
      await move(early.id, "2026-10-31T17:30:00Z");
      const local = await rows<{ id: string; day: string }>(
        tx,
        sql`select id, to_char(starts_at at time zone ${TZ}, 'YYYY-MM-DD') as day from class_session where id in (${late.id}::uuid, ${early.id}::uuid)`,
      );
      await as(tx, ctx("hr"));
      const period = await november(tx);
      const built = byKey(await build(tx, period, T1));
      return { late: late.id, early: early.id, local, built, lines: await linesOf(tx, period) };
    });
    expect(Object.fromEntries(r.local.map((x) => [x.id, x.day]))).toEqual({ [r.late]: "2026-12-01", [r.early]: "2026-11-01" });
    expect(r.lines.some((l) => l.class_session_id === r.late)).toBe(false);
    expect(r.lines.find((l) => l.class_session_id === r.early)).toMatchObject({ teacher_id: T1, branch_id: B1, kind: "session" });
    expect(r.built["T1@B1"]).toMatchObject({ outcome: "created", session_line_count: 7, total_vnd: 7 * 250_000 });
  });

  it("an unpriced statement cannot be approved; with a rate added and a recalculation it can (AC2)", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const t3 = byKey(await build(tx, period))["T3@B2"];
      const refused = await fails(tx, approve(t3.statement_id));
      const [rate] = await rows<{ id: string }>(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
            values (${A.id}, ${B2}, ${T3}, 'per_session', 200000, '2026-01-01') returning id`,
      );
      const again = byKey(await build(tx, period, T3))["T3@B2"];
      return { t3, refused, again, rate: rate.id, approved: await rows(tx, approve(t3.statement_id)), lines: await linesOf(tx, period) };
    });
    expect(r.refused).toMatchObject({ code: "23514", constraint: "pay_statement_unpriced" });
    expect(r.again).toMatchObject({ statement_id: r.t3.statement_id, outcome: "rebuilt", unpriced_line_count: 0, session_line_count: 2, total_vnd: 400_000, version: 5 });
    expect(r.approved).toEqual([{ status: "approved" }]);
    expect(r.lines.filter((l) => l.statement_id === r.t3.statement_id).every((l) => l.pay_rate_id === r.rate)).toBe(true);
  });

  it("refuses an approved period (55000), a period of another center (P0002) and no period (22004)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const novemberA = await november(tx);
      const out = {
        approved: await fails(tx, buildCall(PERIOD1)),
        none: await fails(tx, sql`select * from app_pay_build_statements(null::uuid)`),
        otherCenter: undefined as PgFailure | undefined,
      };
      await as(tx, OWNER_B);
      out.otherCenter = await fails(tx, buildCall(novemberA));
      return out;
    });
    expect(r.approved).toMatchObject({ code: "55000", constraint: "pay_statement_period_locked" });
    expect(r.none).toMatchObject({ code: "22004" });
    expect(r.otherCenter).toMatchObject({ code: "P0002", constraint: "pay_statement_build_period_not_found" });
  });
});

// ===== AC3: recalculation ========================================================================

describe("recalculation (#142 AC3)", () => {
  it("is idempotent: the same session lines again, adjustments kept, versions raised, totals include adjustments", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const first = byKey(await build(tx, period));
      const before = await linesOf(tx, period);
      const [bonus] = await rows<{ id: string }>(tx, adjustment(first["T1@B1"].statement_id, B1, T1, 100_000));
      const [deduction] = await rows<{ id: string }>(tx, adjustment(first["T3@B2"].statement_id, B2, T3, -50_000));
      const second = byKey(await build(tx, period));
      return { first, second, before, after: await linesOf(tx, period), bonus: bonus.id, deduction: deduction.id };
    });
    const shape = (ls: Line[]) =>
      ls
        .filter((l) => l.kind === "session")
        .map(({ statement_id, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd }) => ({ statement_id, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd }));
    expect(shape(r.after)).toEqual(shape(r.before));
    expect(r.after.filter((l) => l.kind === "adjustment").map((l) => l.id).sort()).toEqual([r.bonus, r.deduction].sort());
    for (const k of Object.keys(r.first)) {
      expect(r.second[k].statement_id, k).toBe(r.first[k].statement_id);
      expect(r.second[k]).toMatchObject({ outcome: "rebuilt", version: ["T1@B1", "T3@B2"].includes(k) ? 6 : 5 /* the adjustment added in between */, session_line_count: r.first[k].session_line_count });
    }
    expect(r.second["T1@B1"]).toMatchObject({ adjustment_line_count: 1, total_vnd: 2_100_000 });
    expect(r.second["T3@B2"]).toMatchObject({ adjustment_line_count: 1, total_vnd: -50_000, unpriced_line_count: 2 });
  });

  it("follows a corrected rate, a session no longer taught, and discards a draft left with no line", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await november(tx);
      const first = byKey(await build(tx, period));
      await tx.execute(sql`update pay_rate set amount_vnd = 260000, version = version + 1 where id = ${rateOf(T1, B1).id}`);
      const [one] = await novemberSessions(tx, "taught", sql`branch_id = ${B1} and teacher_id = ${T1} and substitute_teacher_id is null`);
      await tx.execute(sql`update class_session set status = 'scheduled', taught_at = null where id = ${one.id}`);
      const t3 = await novemberSessions(tx, "taught", sql`branch_id = ${B2} and teacher_id = ${T3}`);
      await tx.execute(sql`update class_session set status = 'scheduled', taught_at = null where id in (${sql.join(t3.map((s) => sql`${s.id}::uuid`), sql`, `)})`);
      const second = await build(tx, period);
      const left = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement where id = ${first["T3@B2"].statement_id}`);
      return { first, second: byKey(second), lines: await linesOf(tx, period), untaught: one.id, left: left[0].n };
    });
    expect(r.second["T1@B1"]).toMatchObject({ outcome: "rebuilt", session_line_count: 7, total_vnd: 7 * 260_000 });
    expect(r.lines.some((l) => l.class_session_id === r.untaught)).toBe(false);
    expect(r.second["T3@B2"]).toMatchObject({ statement_id: r.first["T3@B2"].statement_id, outcome: "discarded", session_line_count: 0, total_vnd: 0, version: 3 });
    expect(r.left).toBe(0);
    expect(r.second["T1@B2"]).toMatchObject({ outcome: "rebuilt", total_vnd: 1_000_000 });
  });

  it("one teacher: a session whose substitute was removed moves from the substitute's draft to the teacher's", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await november(tx);
      const first = byKey(await build(tx, period));
      const [covered] = await novemberSessions(tx, "taught", sql`substitute_teacher_id is not null and branch_id = ${B1}`);
      const [cls] = await rows<{ teacher_id: string }>(tx, sql`select teacher_id from class_session where id = ${covered.id}`);
      await tx.execute(sql`update class_session set substitute_teacher_id = null where id = ${covered.id}`);
      await as(tx, ctx("hr"));
      const second = byKey(await build(tx, period, cls.teacher_id));
      return { first, second, covered: covered.id, owner: cls.teacher_id, lines: await linesOf(tx, period) };
    });
    expect(r.owner).toBe(T2);
    expect(Object.keys(r.second).sort()).toEqual(["T1@B1", "T2@B1"]);
    expect(r.second["T1@B1"]).toMatchObject({ outcome: "rebuilt", session_line_count: 7, total_vnd: 7 * 250_000 });
    expect(r.second["T2@B1"]).toMatchObject({ outcome: "rebuilt", session_line_count: 8 });
    const moved = r.lines.find((l) => l.class_session_id === r.covered)!;
    expect(moved).toMatchObject({ teacher_id: T2, statement_id: r.first["T2@B1"].statement_id, unit: "per_hour", quantity: 90 });
    // Teacher 1's branch 2 part was not in scope: untouched.
    expect(r.second["T1@B2"]).toBeUndefined();
  });

  it("never touches an approved statement: its lines stay, a session taught after approval is counted unpaid, no second statement", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await november(tx);
      const first = byKey(await build(tx, period));
      await tx.execute(approve(first["T1@B1"].statement_id));
      const before = (await linesOf(tx, period)).filter((l) => l.statement_id === first["T1@B1"].statement_id);
      // Late attendance: the scheduled November session of teacher 1 at branch 1 is now taught; and
      // a raise that would change the approved amounts is added (a new rate from November).
      const [late] = await novemberSessions(tx, "scheduled", sql`branch_id = ${B1}`);
      await tx.execute(sql`update class_session set status = 'taught' where id = ${late.id}`);
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
                           values (${A.id}, ${B1}, ${T1}, 'per_session', 300000, '2026-11-01')`);
      const second = byKey(await build(tx, period));
      const after = (await linesOf(tx, period)).filter((l) => l.statement_id === first["T1@B1"].statement_id);
      const count = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement where period_id = ${period} and teacher_id = ${T1} and branch_id = ${B1}`);
      return { first, second, before, after, late: late.id, statements: count[0].n, allLines: await linesOf(tx, period) };
    });
    expect(r.after).toEqual(r.before);
    expect(r.second["T1@B1"]).toMatchObject({ outcome: "approved", unpaid_session_count: 1, session_line_count: 8, total_vnd: 2_000_000, version: 3 });
    expect(r.statements).toBe(1);
    expect(r.allLines.some((l) => l.class_session_id === r.late)).toBe(false);
    // The raise is at branch 1 only: the branch 2 draft is rebuilt at the old rate.
    expect(r.second["T1@B2"]).toMatchObject({ outcome: "rebuilt", total_vnd: 1_000_000 });
  });
});

// ===== AC6: who calculates and who reads ===========================================================

describe("who calculates and who reads (#142 AC6; roles.md Teacher pay)", () => {
  it("branch managers, teachers, sales and jobs are refused (42501 pay_statement_build_role)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await november(tx);
      const out: Record<string, PgFailure> = {};
      for (const [k, c] of [
        ["branch_manager", ctx("branch_manager")],
        ["teacher", ctx("teacher")],
        ["sales", ctx("sales")],
        ["system", SYSTEM],
      ] as const) {
        await as(tx, c);
        out[k] = await fails(tx, buildCall(period));
      }
      return out;
    });
    for (const k of ["branch_manager", "teacher", "sales", "system"]) {
      expect(r[k], k).toMatchObject({ code: "42501", constraint: "pay_statement_build_role" });
    }
  });

  it("an HR holding branch 1 only calculates branch 1's parts; branch 2's stay as they were", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await november(tx);
      await build(tx, period);
      const before = await linesOf(tx, period);
      // Something changes at both branches.
      await tx.execute(sql`update pay_rate set amount_vnd = 260000, version = version + 1 where id in (${rateOf(T1, B1).id}::uuid, ${rateOf(T1, B2).id}::uuid)`);
      await as(tx, ctx("hr", [B1]));
      const hrB1 = await build(tx, period);
      await as(tx, ctx("owner"));
      return { hrB1, before, after: await linesOf(tx, period) };
    });
    expect([...new Set(r.hrB1.map((x) => x.branch_id))]).toEqual([B1]);
    const b2 = (ls: Line[]) => ls.filter((l) => l.branch_id === B2);
    expect(b2(r.after)).toEqual(b2(r.before));
    expect(r.after.filter((l) => l.branch_id === B1 && l.teacher_id === T1).every((l) => l.amount_vnd === 260_000)).toBe(true);
    expect(b2(r.after).filter((l) => l.teacher_id === T1).every((l) => l.amount_vnd === 250_000)).toBe(true);
  });

  it("branch managers read their branches' lines, teachers nothing until approved (then their own), sales nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await november(tx);
      const built = byKey(await build(tx, period));
      const seen = async (c: RequestContext) => {
        await as(tx, c);
        const st = await rows<{ id: string }>(tx, sql`select id from pay_statement where period_id = ${period} order by id`);
        const ls = await linesOf(tx, period);
        await as(tx, ctx("owner"));
        return { statements: st.map((s) => s.id), lines: ls.length, branches: [...new Set(ls.map((l) => l.branch_id))].sort() };
      };
      const out = {
        built,
        bm: await seen(ctx("branch_manager")),
        teacherDraft: await seen(ctx("teacher")),
        sales: await seen(ctx("sales")),
        teacherApproved: undefined as Awaited<ReturnType<typeof seen>> | undefined,
      };
      await tx.execute(approve(built["T1@B1"].statement_id));
      out.teacherApproved = await seen(ctx("teacher"));
      return out;
    });
    expect(r.bm.statements.sort()).toEqual([r.built["T1@B1"].statement_id, r.built["T2@B1"].statement_id].sort());
    expect(r.bm).toMatchObject({ lines: 15, branches: [B1] });
    expect(r.teacherDraft).toEqual({ statements: [], lines: 0, branches: [] });
    expect(r.sales).toEqual({ statements: [], lines: 0, branches: [] });
    expect(r.teacherApproved).toEqual({ statements: [r.built["T1@B1"].statement_id], lines: 8, branches: [B1] });
  });

  it("the seeded open period: drafts with only adjustments are rebuilt and kept (nothing taught in 2020-02)", async () => {
    const r = await inRollback(ctx("hr"), (tx) => build(tx, PERIOD2));
    expect(r.map((x) => [key(x), x.outcome, x.session_line_count, x.adjustment_line_count])).toEqual([
      ["T1@B1", "rebuilt", 0, 1],
      ["T3@B2", "rebuilt", 0, 1],
    ]);
  });
});

// ===== Audit ======================================================================================

describe("payroll_period.* and pay_statement.* audit entries are restricted as pay", () => {
  it("are in the `pay` family in the database and in AUDIT_RESTRICTED_ACTIONS", async () => {
    const cats = await inRollback(ctx("owner"), (tx) =>
      rows<{ action: string; cat: string }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as cat from unnest(${sql.raw(`ARRAY[${ACTIONS_0093.map((a) => `'${a}'`).join(", ")}]`)}) a order by a collate "C"`,
      ),
    );
    expect(cats).toEqual([...ACTIONS_0093].sort().map((action) => ({ action, cat: "pay" })));
    for (const a of ACTIONS_0093) expect(AUDIT_RESTRICTED_ACTIONS[a]).toBe("pay");
  });

  it("statement entries are read by the pay readers of their branch; period entries (no branch) by the pay roles", async () => {
    const MARK = `t142-${crypto.randomUUID()}`;
    const seen = async (viewer: RequestContext) =>
      inRollback(ctx("owner"), async (tx) => {
        for (const [action, branch, entity] of [
          ["pay_statement.built", B1, "pay_statement"],
          ["pay_statement.rebuilt", B2, "pay_statement"],
          ["pay_statement.discarded", B2, "pay_statement"],
          ["payroll_period.created", null, "payroll_period"],
        ] as const) {
          await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
            values (${A.id}, ${branch}, 'user', ${user("owner")}, ${action}, ${entity}, ${MARK}, '{"totalVnd": 250000}'::jsonb)`);
        }
        await setRequestContext(tx, viewer);
        const [c] = await rows<{ b1: number; b2: number; none: number }>(
          tx,
          sql`select count(*) filter (where branch_id = ${B1})::int as b1, count(*) filter (where branch_id = ${B2})::int as b2,
                     count(*) filter (where branch_id is null)::int as none
                from audit_log where entity_id = ${MARK}`,
        );
        return c;
      });
    for (const role of ["owner", "accountant", "hr"] as const) expect(await seen(ctx(role)), role).toEqual({ b1: 1, b2: 2, none: 1 });
    expect(await seen(ctx("branch_manager"))).toEqual({ b1: 1, b2: 0, none: 1 });
    for (const role of ["sales", "teacher"] as const) expect(await seen(ctx(role)), role).toEqual({ b1: 0, b2: 0, none: 0 });
    expect(await seen(SYSTEM)).toEqual({ b1: 0, b2: 0, none: 0 });
  });
});

// ===== Rollback ===================================================================================

describe("rollback of 0093 (drizzle/down/0093_pay_statement_build.sql)", () => {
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
      await tx<{ fns: number; cat: string | null; rate: string | null; actions: string; statements: number }[]>`
        select (select count(*)::int from pg_proc where proname = 'app_pay_build_statements') as fns,
               app_audit_action_category('pay_statement.built') as cat,
               app_audit_action_category('pay_rate.created') as rate,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions,
               (select count(*)::int from pg_class where relname = 'pay_statement' and relkind = 'r') as statements`
    )[0];
  const insertEntry = (tx: postgres.TransactionSql) =>
    tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
       values (${A.id}, ${B1}, 'system', 'pay_statement.built', 'pay_statement', gen_random_uuid()::text)`;

  it("refuses while a payroll period or pay statement audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(DOWN_0093);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has payroll period or pay statement entries; remove them by hand before rolling back 0093/);
  });

  it("drops the build, restores 0092's audit list and 0089's category; the up file restores them; older chains roll 0093 back first", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      const before = await state(tx);
      // 0094 (#154), 0096 (#131) and 0097 (#143) are newer: rolled back first (ROLLBACK_0094 runs
      // ROLLBACK_0096, which runs ROLLBACK_0097, first), re-applied last (REAPPLY_0094 ends with
      // REAPPLY_0096, which ends with REAPPLY_0097).
      await tx.unsafe(ROLLBACK_0094);
      await tx.unsafe(CLEAR_0093);
      await tx.unsafe(DOWN_0093);
      const down = await state(tx);
      await tx.unsafe(UP_0093);
      await tx.unsafe(REAPPLY_0094);
      const up = await state(tx);
      await tx.unsafe(ROLLBACK_0093);
      const again = await state(tx);
      await tx.unsafe(REAPPLY_0093);
      await tx.unsafe(ROLLBACK_0092);
      const at0090 = await state(tx);
      await tx.unsafe(REAPPLY_0092);
      await tx.unsafe(ROLLBACK_0090);
      const at0089 = await state(tx);
      await tx.unsafe(REAPPLY_0090);
      await tx.unsafe(ROLLBACK_0089);
      const at0087 = await state(tx);
      await tx.unsafe(REAPPLY_0089);
      await tx.unsafe(ROLLBACK_0087);
      const at0086 = await state(tx);
      await tx.unsafe(REAPPLY_0087);
      return { before, down, up, again, at0090, at0089, at0087, at0086, last: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ fns: 1, cat: "pay", rate: "pay", statements: 1 });
    expect(out.before.actions).toContain("'pay_statement.discarded'");
    expect(out.before.actions).toContain("'pay_statement.approved'");
    expect(out.before.actions).toContain("'trial.booked'");
    expect(out.down).toMatchObject({ fns: 0, cat: null, rate: "pay", statements: 1 });
    expect(out.down.actions).not.toContain("pay_statement.");
    expect(out.down.actions).not.toContain("payroll_period.");
    expect(out.down.actions).toContain("'pay_rate.deleted'");
    expect(out.down.actions).toContain("'room_booking.cancelled'");
    expect(out.down.actions).toContain("'class.clash_overridden'");
    expect(out.up).toEqual(out.before);
    expect(out.again).toEqual(out.down);
    expect(out.at0090).toMatchObject({ fns: 0, cat: null, rate: "pay", statements: 1 });
    expect(out.at0090.actions).not.toContain("class.clash_overridden");
    expect(out.at0090.actions).toContain("'room_booking.cancelled'");
    expect(out.at0089).toMatchObject({ fns: 0, cat: null, rate: "pay", statements: 1 });
    expect(out.at0089.actions).not.toContain("room_booking.");
    expect(out.at0089.actions).toContain("'pay_rate.deleted'");
    expect(out.at0087).toMatchObject({ fns: 0, cat: null, rate: null, statements: 1 });
    expect(out.at0086).toMatchObject({ fns: 0, cat: null, rate: null, statements: 0 });
    expect(out.last).toEqual(out.before);
  });

  it("is chained newest first: ROLLBACK_0092 starts with ROLLBACK_0093 and REAPPLY_0092 ends with REAPPLY_0093, and every older chain inherits it", () => {
    // 0094 (#154) is newer still: ROLLBACK_0093 runs it first, REAPPLY_0093 re-applies it last.
    expect(ROLLBACK_0093).toBe(`${ROLLBACK_0094}\n${CLEAR_0093}\n${DOWN_0093}`);
    expect(REAPPLY_0093).toBe(`${UP_0093}\n${REAPPLY_0094}`);
    expect(ROLLBACK_0092).toBe(`${ROLLBACK_0093}\n${CLEAR_0092}\n${DOWN_0092}`);
    expect(REAPPLY_0092).toBe(`${UP_0092}\n${REAPPLY_0093}`);
    expect(ROLLBACK_0090.startsWith(`${ROLLBACK_0093}\n`)).toBe(true);
    expect(REAPPLY_0090.endsWith(`\n${REAPPLY_0093}`)).toBe(true);
    expect(ROLLBACK_0089.startsWith(`${ROLLBACK_0093}\n`)).toBe(true);
    expect(REAPPLY_0089.endsWith(`\n${REAPPLY_0093}`)).toBe(true);
    expect(ROLLBACK_0087.startsWith(`${ROLLBACK_0093}\n`)).toBe(true);
    expect(REAPPLY_0087.endsWith(`\n${REAPPLY_0093}`)).toBe(true);
  });
});
