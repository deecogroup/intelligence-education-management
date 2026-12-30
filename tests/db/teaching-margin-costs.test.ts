// Known costs and teaching margin (issue #159, drizzle/0177_teaching_margin_costs.sql; ADR 0024):
// app_teaching_cost_months (pay and commission) and app_message_cost_months give costs per branch,
// course and month; only the owner and the roles in reports.teaching_margin_roles (nobody by default)
// read them; the sum over courses equals the pay and commission report (0099); message costs are the
// same for an admitted accountant as for the owner although accountants read no message; the
// rollback. Runs as the APP role (iem_app) against the seed. Every case rolls back.
import { sql, type SQL } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { can } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0174, ROLLBACK_0174 } from "./rollback-0174";
import { REAPPLY_0177, ROLLBACK_0177 } from "./rollback-0177";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]) => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const OWNER_B: RequestContext = { tenantId: B.id, userId: user("owner", B).id, role: "owner", branchIds: B.branches.map((b) => b.id) };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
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
const rows = async <T = Record<string, unknown>>(tx: Tx, q: SQL): Promise<T[]> => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
type PgFailure = { code?: string; constraint?: string };
async function outcome(tx: Tx, q: SQL): Promise<PgFailure | "ok"> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name };
  }
}
/** As the owner. */
const showTo = (tx: Tx, roles: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'reports.teaching_margin_roles', ${JSON.stringify(roles)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const ids = (branchIds: string[] | null) => (branchIds === null ? sql`null::uuid[]` : sql.raw(`ARRAY[${branchIds.map((b) => `'${b}'`).join(", ")}]::uuid[]`));

type Cost = { branch_id: string; course_id: string | null; month: string; pay_a: number; pay_d: number; com_a: number; com_d: number; com_u: number };
const costCall = (from: string, to: string, branchIds: string[] | null = null) =>
  sql`select branch_id, course_id, to_char(month, 'YYYY-MM') as month, pay_approved_vnd::float8 as pay_a, pay_draft_vnd::float8 as pay_d,
             commission_approved_vnd::float8 as com_a, commission_draft_vnd::float8 as com_d, commission_unfiled_vnd::float8 as com_u
        from app_teaching_cost_months(${ids(branchIds)}, ${from}::date, ${to}::date)`;
type Msg = { branch_id: string; course_id: string | null; month: string; cost: number; n: number; zero: number };
const messageCall = (from: string, to: string, branchIds: string[] | null = null) =>
  sql`select branch_id, course_id, to_char(month, 'YYYY-MM') as month, cost_vnd::float8 as cost, message_count as n, zero_cost_count as zero
        from app_message_cost_months(${ids(branchIds)}, ${from}::date, ${to}::date)`;

const REFUSED = { code: "42501", constraint: "teaching_margin_role" };

describe("who reads the costs (owner decision; reports.teaching_margin_roles)", () => {
  it.each([
    { shown: null, allowed: ["owner"] },
    { shown: [], allowed: ["owner"] },
    { shown: ["accountant"], allowed: ["owner", "accountant"] },
    { shown: ["branch_manager"], allowed: ["owner", "branch_manager"] },
    { shown: ["branch_manager", "accountant"], allowed: ["owner", "branch_manager", "accountant"] },
    // A list the registry would refuse closes the figures instead of opening them.
    { shown: ["branch_manager", "hr"], allowed: ["owner"] },
  ])("setting $shown: $allowed", async ({ shown, allowed }) => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      if (shown) await showTo(tx, shown);
      const out: Record<string, unknown[]> = {};
      for (const role of STAFF_ROLES) {
        await as(tx, ctx(role));
        out[role] = [await outcome(tx, costCall("2020-01-01", "2020-02-01")), await outcome(tx, messageCall("2020-01-01", "2020-02-01"))];
      }
      await as(tx, SYSTEM);
      out.system = [await outcome(tx, costCall("2020-01-01", "2020-02-01")), await outcome(tx, messageCall("2020-01-01", "2020-02-01"))];
      return out;
    });
    for (const role of STAFF_ROLES) {
      const open = allowed.includes(role);
      expect(r[role], role).toEqual(open ? ["ok", "ok"] : [REFUSED, REFUSED]);
      // The permission map is the widest case: whoever the database lets in may also pass it.
      if (open) expect(can(ctx(role), "read", "teaching_margin"), role).toBe(true);
    }
    expect(r.system).toEqual([REFUSED, REFUSED]);
  });

  it("refuses a malformed range or branch list (22023 teaching_margin_filter)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: (PgFailure | "ok")[] = [];
      for (const call of [costCall, messageCall]) {
        for (const [from, to] of [["2020-01-01", "2020-02-02"], ["2020-02-01", "2020-01-01"], ["2020-01-01", "2022-01-01"]]) out.push(await outcome(tx, call(from, to)));
      }
      for (const fn of ["app_teaching_cost_months", "app_message_cost_months"])
        out.push(await outcome(tx, sql`select * from ${sql.identifier(fn)}(array[null]::uuid[], '2020-01-01', '2020-01-01')`));
      return out;
    });
    expect(r).toHaveLength(8);
    for (const x of r) expect(x).toEqual({ code: "22023", constraint: "teaching_margin_filter" });
  });
});

describe("teacher pay and commission per course (app_teaching_cost_months)", () => {
  it("a session line goes to its class's course, an adjustment to no course, and courses add up to the pay report", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [period] = await rows<{ id: string }>(
        tx,
        sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-01', '2026-11-30') returning id`,
      );
      await tx.execute(sql`select * from app_pay_build_statements(${period.id}::uuid, null::uuid)`);
      const [part] = await rows<{ id: string; branch_id: string; teacher_id: string }>(
        tx,
        sql`select id, branch_id, teacher_id from pay_statement where period_id = ${period.id} and branch_id = ${B1} order by id limit 1`,
      );
      await tx.execute(sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note)
                           values (${A.id}, ${B1}, ${part.id}, ${part.teacher_id}, 'adjustment', 70000, 'Điều chỉnh (mẫu)')`);
      const byCourse = await rows<{ branch_id: string; course_id: string; v: number }>(
        tx,
        sql`select l.branch_id, c.course_id, sum(l.amount_vnd)::float8 as v
              from pay_statement_line l join pay_statement s on s.id = l.statement_id
              join class_session cs on cs.id = l.class_session_id join class c on c.id = cs.class_id
             where s.period_id = ${period.id} group by 1, 2 having sum(l.amount_vnd) <> 0`,
      );
      const report = await rows<{ branch_id: string; v: number }>(tx, sql`select branch_id, draft_vnd::float8 as v from app_pay_report_months(null, '2026-11-01', '2026-11-01')`);
      return { costs: (await rows<Cost>(tx, costCall("2026-11-01", "2026-11-01"))).filter((x) => x.pay_d !== 0), byCourse, report };
    });
    expect(r.byCourse.length).toBeGreaterThan(1);
    for (const e of r.byCourse) expect(r.costs.find((c) => c.branch_id === e.branch_id && c.course_id === e.course_id)?.pay_d).toBe(e.v);
    expect(r.costs.find((c) => c.branch_id === B1 && c.course_id === null)?.pay_d).toBe(70_000);
    for (const b of r.report) expect(r.costs.filter((c) => c.branch_id === b.branch_id).reduce((s, c) => s + c.pay_d, 0)).toBe(b.v);
  });

  it("a correction of an earlier session line goes to that session's course", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-01', '2026-11-30') returning id`);
      await tx.execute(sql`select * from app_pay_build_statements(${p.id}::uuid, null::uuid)`);
      const [s] = await rows<{ id: string; version: number; teacher_id: string }>(
        tx,
        sql`select id, version, teacher_id from pay_statement s where period_id = ${p.id} and branch_id = ${B1}
               and not exists (select 1 from pay_statement_line l where l.statement_id = s.id and l.amount_vnd is null) order by id limit 1`,
      );
      await tx.execute(sql`select * from app_pay_approve_statements(array[${s.id}]::uuid[], array[${s.version}]::integer[])`);
      const [line] = await rows<{ id: string; course_id: string }>(
        tx,
        sql`select l.id, c.course_id from pay_statement_line l join class_session cs on cs.id = l.class_session_id join class c on c.id = cs.class_id
             where l.statement_id = ${s.id} order by l.id limit 1`,
      );
      const [next] = await rows<{ id: string }>(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2027-06-01', '2027-06-30') returning id`);
      const [draft] = await rows<{ id: string }>(
        tx,
        sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${B1}, ${next.id}, ${s.teacher_id}) returning id`,
      );
      await tx.execute(sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, amount_vnd, note, corrects_line_id)
                           values (${A.id}, ${B1}, ${draft.id}, ${s.teacher_id}, 'adjustment', -25000, 'Sửa buổi trước (mẫu)', ${line.id})`);
      const costs = await rows<Cost>(tx, costCall("2027-06-01", "2027-06-01"));
      return { course: line.course_id, costs };
    });
    expect(r.costs.filter((c) => c.pay_d !== 0 || c.pay_a !== 0)).toEqual([expect.objectContaining({ branch_id: B1, course_id: r.course, pay_d: -25_000, pay_a: 0 })]);
  });

  it("a commission line goes to its enrolment's course; courses add up to the commission report, before and after the month is filed", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await rows<{ m: string }>(tx, sql`select to_char(max(date_trunc('month', earned_on)), 'YYYY-MM-DD') as m from commission_line where statement_id is null`);
      const read = async () => ({
        costs: await rows<Cost>(tx, costCall(m.m, m.m)),
        report: await rows<{ branch_id: string; a: number; d: number; u: number }>(
          tx,
          sql`select branch_id, approved_vnd::float8 as a, draft_vnd::float8 as d, unfiled_vnd::float8 as u from app_commission_report_months(null, ${m.m}::date, ${m.m}::date)`,
        ),
      });
      const byCourse = await rows<{ branch_id: string; course_id: string; v: number }>(
        tx,
        sql`select l.branch_id, e.course_id, sum(l.amount_vnd)::float8 as v from commission_line l join enrolment e on e.id = l.enrolment_id
             where l.statement_id is null and date_trunc('month', l.earned_on) = ${m.m}::date group by 1, 2 having sum(l.amount_vnd) <> 0`,
      );
      const before = await read();
      for (const b of [B1, B2]) await tx.execute(sql`select * from app_commission_build_statements(${b}::uuid, ${m.m}::date)`);
      return { byCourse, before, after: await read() };
    });
    expect(r.byCourse.length).toBeGreaterThan(0);
    for (const e of r.byCourse) expect(r.before.costs.find((c) => c.branch_id === e.branch_id && c.course_id === e.course_id)?.com_u).toBe(e.v);
    for (const { costs, report } of [r.before, r.after]) {
      for (const b of report) {
        const mine = costs.filter((c) => c.branch_id === b.branch_id);
        expect(mine.reduce((s, c) => s + c.com_a, 0)).toBe(b.a);
        expect(mine.reduce((s, c) => s + c.com_d, 0)).toBe(b.d);
        expect(mine.reduce((s, c) => s + c.com_u, 0)).toBe(b.u);
      }
    }
    expect(r.after.report.some((b) => b.d !== 0)).toBe(true);
  });

  it("branches: an admitted manager or accountant reads only theirs, a filter never widens, another center sees nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await showTo(tx, ["branch_manager", "accountant"]);
      const owner = await rows<Cost>(tx, costCall("2020-01-01", "2020-02-01"));
      await as(tx, ctx("branch_manager", [B1]));
      const manager = await rows<Cost>(tx, costCall("2020-01-01", "2020-02-01"));
      await as(tx, ctx("accountant", [B1]));
      const accountant = await rows<Cost>(tx, costCall("2020-01-01", "2020-02-01"));
      const other = await rows<Cost>(tx, costCall("2020-01-01", "2020-02-01", [B2]));
      await as(tx, OWNER_B);
      return { owner, manager, accountant, other, foreign: await rows<Cost>(tx, costCall("2020-01-01", "2020-02-01", [B1, B2])) };
    });
    const b1 = r.owner.filter((c) => c.branch_id === B1);
    expect(b1.length).toBeGreaterThan(0);
    expect(b1.length).toBeLessThan(r.owner.length);
    expect(r.manager).toEqual(b1);
    expect(r.accountant).toEqual(b1);
    expect(r.other).toEqual([]);
    expect(r.foreign).toEqual([]);
  });
});

describe("message costs per course (app_message_cost_months)", () => {
  /**
   * As the system actor: sent messages of branch 1 in a month nothing else is sent in: two about a
   * session, one about an enrolment, one about a student, and one at the first local minute of the month.
   */
  async function send(tx: Tx) {
    await as(tx, ctx("owner"));
    const [link] = await rows<{ student_id: string; guardian_id: string; enrolment_id: string; enrolment_course: string }>(
      tx,
      sql`select e.student_id, sg.guardian_id, e.id as enrolment_id, e.course_id as enrolment_course
            from enrolment e join student s on s.id = e.student_id and s.branch_id = ${B1} join student_guardian sg on sg.student_id = e.student_id
           where e.branch_id = ${B1} order by e.id limit 1`,
    );
    const [session] = await rows<{ id: string; course_id: string }>(
      tx,
      sql`select cs.id, c.course_id from class_session cs join class c on c.id = cs.class_id where cs.branch_id = ${B1} order by cs.id limit 1`,
    );
    await as(tx, SYSTEM);
    const add = async (type: string, related: string, relatedId: string, occasion: string, channel: string, cost: number, at: string) => {
      const [m] = await rows<{ id: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
            values (${A.id}, ${B1}, ${type}, 'guardian', ${link.student_id}, ${link.guardian_id}, ${related}, ${relatedId}, ${occasion}) returning id`,
      );
      await tx.execute(sql`update message set status = 'sending', attempts = 1, last_attempt_at = ${at}::timestamptz, channel = ${channel}, rendered_text = 'Văn bản mẫu (giả)' where id = ${m.id}`);
      await tx.execute(sql`update message set status = 'sent', sent_at = ${at}::timestamptz, cost_vnd = ${cost} where id = ${m.id}`);
    };
    await add("absent_notice", "class_session", session.id, "t159a", "sms", 500, "2031-03-10T05:00:00Z");
    // 2031-02-28 17:00 UTC is midnight of 1 March in the center's time zone.
    await add("absent_notice", "class_session", session.id, "t159b", "sms", 300, "2031-02-28T17:00:00Z");
    await add("payment_reminder", "enrolment", link.enrolment_id, "t159c", "zalo", 0, "2031-03-11T05:00:00Z");
    await add("consent_request", "student", link.student_id, "t159d", "sms", 700, "2031-03-12T05:00:00Z");
    // The last minute of February, local time: not March's.
    await add("consent_request", "student", link.student_id, "t159e", "sms", 9, "2031-02-28T16:59:00Z");
    await as(tx, ctx("owner"));
    return { session: session.course_id, enrolment: link.enrolment_course };
  }

  it("counts sent messages in their local month, by the course of the related record, else no course", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const courses = await send(tx);
      return { courses, got: await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01")), feb: await rows<Msg>(tx, messageCall("2031-02-01", "2031-02-01")) };
    });
    const at = (course: string | null) => r.got.filter((m) => m.course_id === course);
    expect(r.got.every((m) => m.branch_id === B1 && m.month === "2031-03")).toBe(true);
    expect(r.got.reduce((s, m) => s + m.cost, 0)).toBe(1_500);
    expect(r.got.reduce((s, m) => s + m.n, 0)).toBe(4);
    expect(r.got.reduce((s, m) => s + m.zero, 0)).toBe(1);
    expect(at(null)).toEqual([expect.objectContaining({ cost: 700, n: 1, zero: 0 })]);
    expect(at(r.courses.session)[0]).toMatchObject({ cost: 800 });
    expect(at(r.courses.enrolment)[0].zero).toBe(1);
    expect(r.feb).toEqual([expect.objectContaining({ course_id: null, cost: 9, n: 1 })]);
  });

  it("an admitted accountant gets the owner's sums for their branches and still reads no message; others stay scoped", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await send(tx);
      await showTo(tx, ["branch_manager", "accountant"]);
      const owner = await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01"));
      await as(tx, ctx("accountant", [B1]));
      const accountant = await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01"));
      const direct = await rows(tx, sql`select id from message`);
      await as(tx, ctx("accountant", [B2]));
      const elsewhere = await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01"));
      const named = await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01", [B1]));
      await as(tx, ctx("branch_manager", [B1]));
      const manager = await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01"));
      await as(tx, OWNER_B);
      return { owner, accountant, direct, elsewhere, named, manager, foreign: await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01", [B1])) };
    });
    expect(r.owner.length).toBeGreaterThan(1);
    expect(r.accountant).toEqual(r.owner);
    expect(r.manager).toEqual(r.owner);
    expect(r.direct).toEqual([]);
    expect(r.elsewhere).toEqual([]);
    expect(r.named).toEqual([]);
    expect(r.foreign).toEqual([]);
  });

  it("a message sent in center A is invisible to center B's sums, and B's accountant named by B's setting reads none of A", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await send(tx);
      await as(tx, OWNER_B);
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${B.id}, 'reports.teaching_margin_roles', '["accountant"]'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      const owner = await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01"));
      const acc = user("accountant", B);
      await as(tx, { tenantId: B.id, userId: acc.id, role: "accountant", branchIds: acc.branchIds });
      return { owner, accountant: await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01")), named: await rows<Msg>(tx, messageCall("2031-03-01", "2031-03-01", [B1])) };
    });
    expect(r.owner).toEqual([]);
    expect(r.accountant).toEqual([]);
    expect(r.named).toEqual([]);
  });
});

describe("another center never reads this center's costs (0177 functions, tenant isolation)", () => {
  it("center B's owner, asking for all branches or naming center A's, gets no row of center A; center A's owner none of B's", async () => {
    const r = await inRollback(OWNER_B, async (tx) => {
      // Even a setting row in center B naming roles opens nothing of A.
      const b = { cost: await rows<Cost>(tx, costCall("2020-01-01", "2021-12-01")), msg: await rows<Msg>(tx, messageCall("2031-01-01", "2031-12-01")) };
      const named = { cost: await rows<Cost>(tx, costCall("2020-01-01", "2021-12-01", [B1, B2])), msg: await rows<Msg>(tx, messageCall("2031-01-01", "2031-12-01", [B1, B2])) };
      await as(tx, ctx("owner"));
      const a = { cost: await rows<Cost>(tx, costCall("2020-01-01", "2021-12-01")), msg: await rows<Msg>(tx, messageCall("2031-01-01", "2031-12-01")) };
      return { b, named, a };
    });
    const bBranches = B.branches.map((x) => x.id);
    for (const row of [...r.b.cost, ...r.b.msg]) expect(bBranches).toContain(row.branch_id);
    expect(r.named.cost).toEqual([]);
    expect(r.named.msg).toEqual([]);
    for (const row of [...r.a.cost, ...r.a.msg]) expect([B1, B2]).toContain(row.branch_id);
    expect(r.a.cost.length).toBeGreaterThan(0);
  });
});

describe("rollback of 0177 (drizzle/down/0177_teaching_margin_costs.sql)", () => {
  it("drops the functions and restores 0030's message rule; the up file restores them; ROLLBACK_0174 rolls 0177 back first", async () => {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const states: { fns: number; policies: string }[] = [];
    try {
      await s.begin(async (tx) => {
        const state = async () => {
          const [x] = await tx<{ fns: number; policies: string }[]>`
            select (select count(*)::int from pg_proc where proname in ('app_teaching_margin_roles', 'app_teaching_cost_months', 'app_message_cost_months')) as fns,
                   (select string_agg(policyname || ':' || roles::text, ',' order by policyname) from pg_policies
                     where tablename = 'message' and policyname in ('message_select', 'message_owner_select')) as policies`;
          states.push({ ...x });
        };
        await state();
        for (const step of [ROLLBACK_0177, REAPPLY_0177, ROLLBACK_0174, REAPPLY_0174]) {
          await tx.unsafe(step);
          await state();
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    const up = { fns: 3, policies: "message_owner_select:{iem_owner},message_select:{iem_app}" };
    const down = { fns: 0, policies: "message_select:{public}" };
    expect(states).toEqual([up, down, up, down, up]);
  });
});
