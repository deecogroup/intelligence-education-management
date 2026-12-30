// Pay statement review, adjustments and approval (issue #143, drizzle/0097_pay_statement_approve.sql;
// defaults rows 64, 211, 212, 226): adjustments (bonus or deduction, signed amount, a note) on
// drafts only; app_pay_approve_statements approves several parts at once, locking them in id
// order, checking versions, all or nothing, naming the refused part; approval refuses a line whose
// rate is no longer the one app_pay_rate_pick chooses (a more specific or backdated rate added
// after the build) or whose hourly amount no longer follows the center's rounding rule; the teacher
// then sees their own approved parts with lines (and adjustment notes) through
// app_my_pay_statements / app_my_pay_statement_lines, never another teacher's; who may approve;
// the four audit actions (restricted as `pay`); the rollback. Runs as the APP role (iem_app)
// against the seed (see tests/db/pay-build.test.ts for the November 2026 sessions and rates).
// Every case rolls back.
import { readFileSync } from "node:fs";
import path from "node:path";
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
import { REAPPLY_0092, ROLLBACK_0092 } from "./rollback-0092";
import { CLEAR_0093, DOWN_0093, REAPPLY_0093, ROLLBACK_0093 } from "./rollback-0093";
import { CLEAR_0094, DOWN_0094, REAPPLY_0094, ROLLBACK_0094, UP_0094 } from "./rollback-0094";
import { CLEAR_0096, DOWN_0096, REAPPLY_0096, ROLLBACK_0096, UP_0096 } from "./rollback-0096";
import { ACTIONS_0097, CLEAR_0097, DOWN_0097, REAPPLY_0097, ROLLBACK_0097, UP_0097 } from "./rollback-0097";
import { REAPPLY_0099, ROLLBACK_0099 } from "./rollback-0099";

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
const PERIOD2 = P.periods[1].id;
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
const adjustment = (statementId: string, branchId: string, teacherId: string, amount: number) =>
  sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
      values (${A.id}, ${branchId}, ${statementId}, ${teacherId}, 'adjustment', ${amount}, 'Điều chỉnh (mẫu)') returning id`;
const setting = (tx: Tx, k: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${k}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);


/** pay_statement_guard's body as 0087 defined it (the function between `AS $$` and `$$;`), as pg_proc.prosrc stores it. */
const GUARD_0087 = (() => {
  const up = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/0087_pay_and_waiting_lists.sql"), "utf8");
  const start = up.indexOf("CREATE FUNCTION pay_statement_guard()");
  const body = up.slice(up.indexOf("AS $$", start) + "AS $$".length);
  return body.slice(0, body.indexOf("$$;"));
})();
/** The DETAIL of the last approval refusal in a fresh savepoint (the part named by the error). */
async function detailOf(tx: Tx, b: Record<string, Built>): Promise<string | undefined> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(approveCall([b["T1@B2"].statement_id, b["T3@B2"].statement_id], [2, 2]));
    });
  } catch (e) {
    const err = e as { detail?: string; cause?: { detail?: string } };
    return (err.cause ?? err).detail;
  }
  return undefined;
}

type Approved = {
  statement_id: string;
  period_id: string;
  branch_id: string;
  teacher_id: string;
  line_count: number;
  session_line_count: number;
  adjustment_line_count: number;
  total_vnd: number;
  version: number;
  approved_at: Date | string | null;
};
const uuids = (ids: string[]) => sql.raw(`ARRAY[${ids.map((i) => `'${i}'`).join(", ")}]::uuid[]`);
const ints = (xs: number[]) => sql.raw(`ARRAY[${xs.join(", ")}]::integer[]`);
const approveCall = (ids: string[], versions: number[]) =>
  sql`select statement_id, period_id, branch_id, teacher_id, line_count, session_line_count, adjustment_line_count,
             total_vnd::float8 as total_vnd, version, approved_at
        from app_pay_approve_statements(${uuids(ids)}, ${ints(versions)})`;
const approveMany = (tx: Tx, parts: { statement_id: string; version: number }[]) =>
  rows<Approved>(tx, approveCall(parts.map((p) => p.statement_id), parts.map((p) => p.version)));
const statusOf = async (tx: Tx, id: string) =>
  (await rows<{ status: string; version: number; approved_by: string | null }>(tx, sql`select status, version, approved_by from pay_statement where id = ${id}`))[0];
/** The course of teacher 1's own (not covered) November sessions at branch 1 (the Starters class). */
async function t1b1Course(tx: Tx): Promise<string> {
  const [r] = await rows<{ course_id: string }>(
    tx,
    sql`select c.course_id from class_session cs join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
         where cs.branch_id = ${B1} and cs.teacher_id = ${T1} and cs.substitute_teacher_id is null and cs.status = 'taught'
           and (cs.starts_at at time zone ${TZ})::date between '2026-11-01' and '2026-11-30' limit 1`,
  );
  return r.course_id;
}

// ===== AC1: adjustments =============================================================================

describe("adjustments on drafts (#143 AC1; defaults row 64)", () => {
  it("HR adds a bonus and a deduction with a note to a draft; they count in the total and survive a recalculation", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const t1 = byKey(await build(tx, period))["T1@B1"];
      await rows(tx, adjustment(t1.statement_id, B1, T1, 150_000));
      await rows(tx, adjustment(t1.statement_id, B1, T1, -30_000));
      return byKey(await build(tx, period, T1))["T1@B1"];
    });
    expect(r).toMatchObject({ outcome: "rebuilt", adjustment_line_count: 2, total_vnd: 2_000_000 + 150_000 - 30_000 });
  });

  it("a note is required, the amount is not 0, and no session or rate is named (shape check)", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const draft = P.statements.find((s) => !s.approve && s.branchId === B1)!;
      const ins = (amount: number, note: string | null) =>
        sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
            values (${A.id}, ${B1}, ${draft.id}, ${draft.teacherId}, 'adjustment', ${amount}, ${note})`;
      return {
        noNote: await fails(tx, ins(100_000, null)),
        blank: await fails(tx, ins(100_000, "   ")),
        zero: await fails(tx, ins(0, "Không (mẫu)")),
      };
    });
    expect(r.noNote).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
    expect(r.blank).toMatchObject({ code: "23514", constraint: "pay_statement_line_note_check" });
    expect(r.zero).toMatchObject({ code: "23514", constraint: "pay_statement_line_shape_check" });
  });

  it("an approved statement takes no adjustment and loses none; branch managers, teachers and sales add none", async () => {
    const approved = P.statements.find((s) => s.approve && s.branchId === B1 && s.teacherId === T1)!;
    const approvedLine = P.lines.find((l) => l.statementId === approved.id)!;
    const draft = P.statements.find((s) => !s.approve && s.branchId === B1)!;
    const r = await inRollback(ctx("hr"), async (tx) => {
      const out: Record<string, unknown> = {
        add: await fails(tx, adjustment(approved.id, B1, T1, 100_000)),
        removed: (await rows(tx, sql`delete from pay_statement_line where id = ${approvedLine.id} returning id`)).length,
      };
      for (const role of ["branch_manager", "teacher", "sales"] as const) {
        await as(tx, ctx(role));
        out[role] = await fails(tx, adjustment(draft.id, B1, draft.teacherId, 100_000));
      }
      await as(tx, ctx("owner"));
      out.stillThere = (await rows(tx, sql`select id from pay_statement_line where id = ${approvedLine.id}`)).length;
      return out;
    });
    expect(r.add).toMatchObject({ code: "23514", constraint: "pay_statement_line_locked" });
    expect(r.removed).toBe(0);
    expect(r.stillThere).toBe(1);
    for (const role of ["branch_manager", "teacher", "sales"]) expect(r[role], role).toMatchObject({ code: "42501" });
  });

  it("an adjustment is removed from a draft (delete); a draft with only adjustments can take one at a new branch (a new part)", async () => {
    const draft = P.statements.find((s) => !s.approve && s.branchId === B1)!;
    const line = P.lines.find((l) => l.statementId === draft.id)!;
    const r = await inRollback(ctx("hr"), async (tx) => {
      const removed = await rows(tx, sql`delete from pay_statement_line where id = ${line.id} and kind = 'adjustment' returning id`);
      // Teacher 1 has no February 2020 part at branch 2: the service creates the draft, then the line.
      const [part] = await rows<{ id: string; status: string }>(
        tx,
        sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${B2}, ${PERIOD2}, ${T1})
            on conflict on constraint pay_statement_tenant_period_teacher_branch_key do nothing returning id, status`,
      );
      const [added] = await rows<{ id: string }>(tx, adjustment(part.id, B2, T1, 80_000));
      return { removed: removed.length, part, added: added.id };
    });
    expect(r.removed).toBe(1);
    expect(r.part.status).toBe("draft");
    expect(r.added).toBeTruthy();
  });
});

// ===== AC2: approval ================================================================================

describe("app_pay_approve_statements (#143 AC2; defaults row 211)", () => {
  it("approves a teacher's parts in one call: locked, stamped, versions raised, totals returned; then the period can be approved", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const b = byKey(await build(tx, period));
      // Teacher 3's branch 2 part has no rate: priced first, then everything is approved.
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
                           values (${A.id}, ${B2}, ${T3}, 'per_session', 200000, '2026-01-01')`);
      const t3 = byKey(await build(tx, period, T3))["T3@B2"];
      const t1 = await approveMany(tx, [b["T1@B1"], b["T1@B2"]]);
      const rest = await approveMany(tx, [b["T2@B1"], t3]);
      const s = await statusOf(tx, b["T1@B1"].statement_id);
      await tx.execute(sql`update payroll_period set status = 'in_review', version = version + 1 where id = ${period}`);
      const [p] = await rows<{ status: string }>(tx, sql`update payroll_period set status = 'approved', version = version + 1 where id = ${period} returning status`);
      return { b, t1, rest, s, period: p.status, addAfter: await fails(tx, adjustment(b["T1@B1"].statement_id, B1, T1, 1)) };
    });
    expect(r.t1.map((x) => x.statement_id)).toEqual([r.b["T1@B1"].statement_id, r.b["T1@B2"].statement_id].sort());
    const one = r.t1.find((x) => x.branch_id === B1)!;
    expect(one).toMatchObject({ teacher_id: T1, line_count: 8, session_line_count: 8, adjustment_line_count: 0, total_vnd: 2_000_000, version: 3 });
    expect(one.approved_at).not.toBeNull();
    expect(r.s).toMatchObject({ status: "approved", version: 3, approved_by: user("hr") });
    expect(r.rest).toHaveLength(2);
    expect(r.period).toBe("approved");
    expect(r.addAfter).toMatchObject({ code: "23514", constraint: "pay_statement_line_locked" });
  });

  it("all or nothing: one unpriced part refuses the call (DETAIL = its id) and the other part stays a draft", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const b = byKey(await build(tx, period));
      const err = await fails(tx, approveCall([b["T1@B2"].statement_id, b["T3@B2"].statement_id], [2, 2]));
      return { b, err, t1: await statusOf(tx, b["T1@B2"].statement_id), detail: await detailOf(tx, b) };
    });
    expect(r.err).toMatchObject({ code: "23514", constraint: "pay_statement_unpriced" });
    expect(r.detail).toBe(r.b["T3@B2"].statement_id);
    expect(r.t1).toMatchObject({ status: "draft", version: 2 });
  });

  it("refuses a stale version (40001), an approved part (23514 locked), bad arguments (22023 / 22004)", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const b = byKey(await build(tx, period));
      const id = b["T1@B1"].statement_id;
      const stale = await fails(tx, approveCall([id], [7]));
      await approveMany(tx, [b["T1@B1"]]);
      return {
        stale,
        locked: await fails(tx, approveCall([id], [3])),
        empty: await fails(tx, sql`select * from app_pay_approve_statements('{}'::uuid[], '{}'::integer[])`),
        mismatch: await fails(tx, approveCall([b["T2@B1"].statement_id], [1, 1])),
        duplicate: await fails(tx, approveCall([b["T2@B1"].statement_id, b["T2@B1"].statement_id], [1, 1])),
        nullVersion: await fails(tx, sql`select * from app_pay_approve_statements(${uuids([b["T2@B1"].statement_id])}, array[null]::integer[])`),
        nulls: await fails(tx, sql`select * from app_pay_approve_statements(null, null)`),
      };
    });
    expect(r.stale).toMatchObject({ code: "40001", constraint: "pay_statement_version_stale" });
    expect(r.locked).toMatchObject({ code: "23514", constraint: "pay_statement_locked" });
    for (const k of ["empty", "mismatch", "duplicate", "nullVersion"] as const) expect(r[k], k).toMatchObject({ code: "22023", constraint: "pay_statement_approve_args" });
    expect(r.nulls).toMatchObject({ code: "22004" });
  });

  it("only owner, accountant and HR (42501 otherwise); a part at a branch the approver does not hold, or of another center, is not found", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const period = await november(tx);
      const b = byKey(await build(tx, period));
      const call = approveCall([b["T1@B2"].statement_id], [2]);
      const out: Record<string, PgFailure | Approved[]> = {};
      for (const [k, c] of [
        ["branch_manager", ctx("branch_manager")],
        ["teacher", ctx("teacher")],
        ["sales", ctx("sales")],
        ["system", SYSTEM],
        ["hrB1", ctx("hr", [B1])],
        ["otherCenter", OWNER_B],
      ] as const) {
        await as(tx, c);
        out[k] = await fails(tx, call);
      }
      await as(tx, ctx("accountant"));
      out.accountant = await rows<Approved>(tx, call);
      return out;
    });
    for (const k of ["branch_manager", "teacher", "sales", "system"]) expect(r[k], k).toMatchObject({ code: "42501", constraint: "pay_statement_approve_role" });
    expect(r.hrB1).toMatchObject({ code: "P0002", constraint: "pay_statement_not_found" });
    expect(r.otherCenter).toMatchObject({ code: "P0002", constraint: "pay_statement_not_found" });
    expect(r.accountant).toHaveLength(1);
  });
});

describe("approval refuses lines another rate or rounding rule now applies to (#141/#142 open item)", () => {
  it("a course rate added after the build (more specific) refuses approval; a recalculation picks it and approval passes", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const t1 = byKey(await build(tx, period))["T1@B1"];
      const course = await t1b1Course(tx);
      const [rate] = await rows<{ id: string }>(
        tx,
        sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, course_id, effective_from)
            values (${A.id}, ${B1}, ${T1}, 'per_session', 275000, ${course}, '2026-01-01') returning id`,
      );
      const refused = await fails(tx, approveCall([t1.statement_id], [t1.version]));
      const plain = await fails(tx, sql`update pay_statement set status = 'approved', version = version + 1 where id = ${t1.statement_id}`);
      const again = byKey(await build(tx, period, T1))["T1@B1"];
      const ok = await approveMany(tx, [again]);
      const lines = (await linesOf(tx, period)).filter((l) => l.statement_id === t1.statement_id && l.kind === "session");
      return { refused, plain, ok, rate: rate.id, lines };
    });
    expect(r.refused).toMatchObject({ code: "23514", constraint: "pay_statement_rate_stale" });
    expect(r.refused.message).toMatch(/another pay rate or rounding rule applies/);
    expect(r.plain).toMatchObject({ code: "23514", constraint: "pay_statement_rate_stale" });
    expect(r.ok).toHaveLength(1);
    // The covered session (a B1 class, not teacher 1's course) keeps the general rate.
    expect(r.lines.filter((l) => l.pay_rate_id === r.rate)).toHaveLength(7);
    expect(r.lines.filter((l) => l.pay_rate_id === rateOf(T1, B1).id)).toHaveLength(1);
  });

  it("a backdated general rate (a later start day, still before the sessions) refuses approval", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const t1 = byKey(await build(tx, period))["T1@B2"];
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
                           values (${A.id}, ${B2}, ${T1}, 'per_session', 260000, '2026-10-01')`);
      return fails(tx, approveCall([t1.statement_id], [t1.version]));
    });
    expect(r).toMatchObject({ code: "23514", constraint: "pay_statement_rate_stale" });
  });

  it("a rate starting after the period changes nothing: approval passes", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const t1 = byKey(await build(tx, period))["T1@B2"];
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from)
                           values (${A.id}, ${B2}, ${T1}, 'per_session', 260000, '2026-12-01')`);
      return approveMany(tx, [t1]);
    });
    expect(r).toHaveLength(1);
  });

  it("a rounding rule changed after the build refuses an hourly part until it is recalculated", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await as(tx, ctx("hr"));
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, level, effective_from)
                           values (${A.id}, ${B1}, ${T2}, 'per_hour', 100001, 'B1', '2026-10-01')`);
      const period = await november(tx);
      const t2 = byKey(await build(tx, period, T2))["T2@B1"];
      await as(tx, ctx("owner"));
      await setting(tx, "money.rounding_unit_vnd", 1000);
      await as(tx, ctx("hr"));
      const refused = await fails(tx, approveCall([t2.statement_id], [t2.version]));
      const again = byKey(await build(tx, period, T2))["T2@B1"];
      return { refused, ok: await approveMany(tx, [again]) };
    });
    expect(r.refused).toMatchObject({ code: "23514", constraint: "pay_statement_rate_stale" });
    expect(r.ok[0].total_vnd).toBe(7 * roundVnd(BigInt(90 * 100_001), BigInt(60), { unitVnd: 1000, mode: "nearest" }));
  });
});

// ===== AC3, AC5: the teacher's own view ===============================================================

describe("the teacher sees their own approved parts with lines per branch (#143 AC3, AC5)", () => {
  it("drafts never; once approved, every part with lines (adjustment notes included) and totals; never another teacher's", async () => {
    const r = await inRollback(ctx("hr"), async (tx) => {
      const period = await november(tx);
      const b = byKey(await build(tx, period));
      await rows(tx, adjustment(b["T1@B2"].statement_id, B2, T1, -40_000));
      await as(tx, ctx("teacher"));
      const draftView = await rows(tx, sql`select * from app_my_pay_statements() where period_id = ${period}`);
      await as(tx, ctx("hr"));
      const t1 = byKey(await build(tx, period, T1));
      await approveMany(tx, [t1["T1@B1"], t1["T1@B2"], b["T2@B1"]]);
      await as(tx, ctx("teacher"));
      const parts = await rows<{ statement_id: string; branch_id: string; line_count: number; total_vnd: number }>(
        tx,
        sql`select statement_id, branch_id, line_count, total_vnd::float8 as total_vnd from app_my_pay_statements() where period_id = ${period} order by branch_id`,
      );
      const lines = await rows<{ statement_id: string; branch_id: string; kind: string; amount_vnd: number; note: string | null; class_session_id: string | null }>(
        tx,
        sql`select statement_id, branch_id, kind, amount_vnd::float8 as amount_vnd, note, class_session_id from app_my_pay_statement_lines(${period})`,
      );
      // The phone screen reads session times and class names of the session lines as the teacher.
      const ids = lines.filter((l) => l.class_session_id).map((l) => l.class_session_id!);
      const sessions = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from class_session cs join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id where cs.id = any(${uuids(ids)})`,
      );
      return { draftView, parts, lines, sessions: sessions[0].n, sessionLines: ids.length, b };
    });
    expect(r.draftView).toEqual([]);
    expect(r.parts.map((p) => p.branch_id)).toEqual([B1, B2].sort());
    expect(r.parts.find((p) => p.branch_id === B2)).toMatchObject({ line_count: 5, total_vnd: 1_000_000 - 40_000 });
    expect(r.lines.every((l) => r.parts.some((p) => p.statement_id === l.statement_id))).toBe(true);
    expect(r.lines.some((l) => l.statement_id === r.b["T2@B1"].statement_id)).toBe(false);
    expect(r.lines.find((l) => l.kind === "adjustment")).toMatchObject({ branch_id: B2, amount_vnd: -40_000, note: "Điều chỉnh (mẫu)" });
    expect(r.sessions).toBe(r.sessionLines);
  });
});

// ===== Audit ==========================================================================================

describe("pay_statement approval, adjustment and export entries are restricted as pay", () => {
  it("are in the `pay` family in the database and in AUDIT_RESTRICTED_ACTIONS", async () => {
    const cats = await inRollback(ctx("owner"), (tx) =>
      rows<{ action: string; cat: string }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as cat from unnest(${sql.raw(`ARRAY[${ACTIONS_0097.map((a) => `'${a}'`).join(", ")}]`)}) a order by a collate "C"`,
      ),
    );
    expect(cats).toEqual([...ACTIONS_0097].sort().map((action) => ({ action, cat: "pay" })));
    for (const a of ACTIONS_0097) expect(AUDIT_RESTRICTED_ACTIONS[a]).toBe("pay");
  });

  it("are read by the pay readers of their branch only", async () => {
    const MARK = `t143-${crypto.randomUUID()}`;
    const seen = async (viewer: RequestContext) =>
      inRollback(ctx("owner"), async (tx) => {
        for (const [action, branch] of [
          ["pay_statement.approved", B1],
          ["pay_statement.adjustment_added", B2],
          ["pay_statement.exported", B2],
        ] as const) {
          await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
            values (${A.id}, ${branch}, 'user', ${user("owner")}, ${action}, 'pay_statement', ${MARK}, '{"totalVnd": 250000}'::jsonb)`);
        }
        await setRequestContext(tx, viewer);
        const [c] = await rows<{ b1: number; b2: number }>(
          tx,
          sql`select count(*) filter (where branch_id = ${B1})::int as b1, count(*) filter (where branch_id = ${B2})::int as b2
                from audit_log where entity_id = ${MARK}`,
        );
        return c;
      });
    for (const role of ["owner", "accountant", "hr"] as const) expect(await seen(ctx(role)), role).toEqual({ b1: 1, b2: 2 });
    expect(await seen(ctx("branch_manager"))).toEqual({ b1: 1, b2: 0 });
    for (const role of ["sales", "teacher"] as const) expect(await seen(ctx(role)), role).toEqual({ b1: 0, b2: 0 });
    expect(await seen(SYSTEM)).toEqual({ b1: 0, b2: 0 });
  });
});

// ===== Rollback =======================================================================================

describe("rollback of 0097 (drizzle/down/0097_pay_statement_approve.sql)", () => {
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
      await tx<{ fns: number; cat: string | null; built: string | null; actions: string; guard: string }[]>`
        select (select count(*)::int from pg_proc where proname = 'app_pay_approve_statements') as fns,
               app_audit_action_category('pay_statement.approved') as cat,
               app_audit_action_category('pay_statement.built') as built,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions,
               (select md5(prosrc) from pg_proc where proname = 'pay_statement_guard') as guard`
    )[0];
  const insertEntry = (tx: postgres.TransactionSql) =>
    tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
       values (${A.id}, ${B1}, 'system', 'pay_statement.approved', 'pay_statement', gen_random_uuid()::text)`;

  it("refuses while an approval, adjustment or export audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(DOWN_0097);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has pay statement approval, adjustment or export entries; remove them by hand before rolling back 0097/);
  });

  it("drops the approve function, restores 0087's guard, 0096's list and 0093's category; the up file restores them; older chains roll 0097 back first", async () => {
    const first = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await insertEntry(tx);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      const before = await state(tx);
      // 0099 (#170, newer) first, as db:rollback would; it is re-applied with 0097's up file.
      await tx.unsafe(ROLLBACK_0099);
      await tx.unsafe(CLEAR_0097);
      await tx.unsafe(DOWN_0097);
      const down = await state(tx);
      const guard0087 = (await tx<{ h: string }[]>`select md5(${GUARD_0087}) as h`)[0].h;
      await tx.unsafe(UP_0097);
      await tx.unsafe(REAPPLY_0099);
      const up = await state(tx);
      await tx.unsafe(ROLLBACK_0097);
      return { before, down, guard0087, up, again: await state(tx) };
    });
    if (first instanceof Error) throw first;
    // A second transaction: every table a chain creates or drops keeps its locks until the end, and all chains in one
    // transaction exceed the server's default lock table.
    const second = await ownerRolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0096);
      const at0094 = await state(tx);
      await tx.unsafe(REAPPLY_0096);
      await tx.unsafe(ROLLBACK_0094);
      const at0093 = await state(tx);
      await tx.unsafe(REAPPLY_0094);
      await tx.unsafe(ROLLBACK_0093);
      const at0092 = await state(tx);
      await tx.unsafe(REAPPLY_0093);
      await tx.unsafe(ROLLBACK_0092);
      await tx.unsafe(REAPPLY_0092);
      await tx.unsafe(ROLLBACK_0087);
      const at0086 = await state(tx);
      await tx.unsafe(REAPPLY_0087);
      return { at0094, at0093, at0092, at0086, last: await state(tx) };
    });
    if (second instanceof Error) throw second;
    const out = { ...first, ...second };
    expect(out.before).toMatchObject({ fns: 1, cat: "pay", built: "pay" });
    expect(out.before.actions).toContain("'pay_statement.exported'");
    expect(out.down).toMatchObject({ fns: 0, cat: null, built: "pay", guard: out.guard0087 });
    expect(out.down.actions).not.toContain("pay_statement.approved");
    expect(out.down.actions).toContain("'pay_statement.discarded'");
    // 0094 (#154, trial lessons) and 0096 (#131, message log) are older: their actions stay.
    expect(out.down.actions).toContain("'trial.cancelled'");
    expect(out.down.actions).toContain("'message.retried'");
    expect(out.before.guard).not.toBe(out.guard0087);
    expect(out.up).toEqual(out.before);
    expect(out.again).toEqual(out.down);
    expect(out.at0094).toMatchObject({ fns: 0, cat: null, built: "pay", guard: out.guard0087 });
    expect(out.at0094.actions).not.toContain("message.viewed");
    expect(out.at0094.actions).toContain("'trial.cancelled'");
    expect(out.at0093).toMatchObject({ fns: 0, cat: null, built: "pay", guard: out.guard0087 });
    expect(out.at0093.actions).not.toContain("trial.");
    expect(out.at0093.actions).toContain("'pay_statement.discarded'");
    expect(out.at0092).toMatchObject({ fns: 0, cat: null, built: null });
    expect(out.at0086).toMatchObject({ fns: 0, cat: null, built: null });
    expect(out.last).toEqual(out.before);
  });

  it("is chained newest first: ROLLBACK_0096 starts with ROLLBACK_0097 and REAPPLY_0096 ends with REAPPLY_0097, and every older chain inherits it", () => {
    expect(ROLLBACK_0097).toBe(`${ROLLBACK_0099}\n${CLEAR_0097}\n${DOWN_0097}`);
    expect(REAPPLY_0097).toBe(`${UP_0097}\n${REAPPLY_0099}`);
    expect(ROLLBACK_0096).toBe(`${ROLLBACK_0097}\n${CLEAR_0096}\n${DOWN_0096}`);
    expect(REAPPLY_0096).toBe(`${UP_0096}\n${REAPPLY_0097}`);
    expect(ROLLBACK_0094).toBe(`${ROLLBACK_0096}\n${CLEAR_0094}\n${DOWN_0094}`);
    expect(REAPPLY_0094).toBe(`${UP_0094}\n${REAPPLY_0096}`);
    expect(ROLLBACK_0093).toBe(`${ROLLBACK_0094}\n${CLEAR_0093}\n${DOWN_0093}`);
    expect(ROLLBACK_0093.startsWith(`${ROLLBACK_0097}\n`)).toBe(true);
    expect(REAPPLY_0093.endsWith(`\n${REAPPLY_0097}`)).toBe(true);
    expect(ROLLBACK_0092.startsWith(`${ROLLBACK_0097}\n`)).toBe(true);
    expect(REAPPLY_0092.endsWith(`\n${REAPPLY_0097}`)).toBe(true);
    expect(ROLLBACK_0087.startsWith(`${ROLLBACK_0097}\n`)).toBe(true);
    expect(REAPPLY_0087.endsWith(`\n${REAPPLY_0097}`)).toBe(true);
  });
});
