// Weekly owner summary, schema part (issue #162, drizzle/0180_owner_weekly_summary.sql, ADR 0023): one
// staff_message per login and week, filed by the system actor only; delivered to an active owner only;
// app_owner_weekly_summary_measures answers the system actor alone, for whole past weeks, and counts as the
// screens count (cash, new enrolments, leavers, attendance, overdue, approvals inbox); the system actor
// still reads no pay statement directly; rollback. Rolled-back transactions on the seeded database.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { StaffContext } from "@/lib/auth/session";
import { listOwnerApprovals } from "@/features/owner-approvals/service";
import { listStudentReportItems } from "@/features/student-reports/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0179, ROLLBACK_0179 } from "./rollback-0179";
import { DOWN_0180, REAPPLY_0180, ROLLBACK_0180 } from "./rollback-0180";

const [A, B] = SEED_TENANTS;
type Tenant = (typeof SEED_TENANTS)[number];
const userOf = (role: StaffRole, t: Tenant = A) => t.users.find((u) => u.role === role)!;
const staff = (role: StaffRole, t: Tenant = A): StaffContext => {
  const u = userOf(role, t);
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (t: Tenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
/** The owner role through drizzle: only to date seeded leavers back, which no app path can do. */
let ownerDb: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  ownerDb = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end();
  await ownerDb?.close();
});

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await db
    .transaction(async (tx) => {
      out = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    })
    .catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
  return out as T;
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
async function code(tx: Tx, q: ReturnType<typeof sql>): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return null;
  } catch (e) {
    return ((e as { cause?: { code?: string } }).cause ?? (e as { code?: string })).code ?? "?";
  }
}
const file = (t: Tenant, userId: string, week: string | null, type = "owner_weekly_summary") =>
  sql`insert into staff_message (tenant_id, message_type, user_id, period_start) values (${t.id}, ${type}, ${userId}, ${week}::date)`;
const MONDAY = "2026-12-07";

describe("staff_message: one summary per login and week", () => {
  it("a second row for the same login and week is refused, ON CONFLICT DO NOTHING keeps one; another week is a new row", async () => {
    const out = await scenario(async (tx, as) => {
      await as(system());
      const o = userOf("owner").id;
      const first = await code(tx, file(A, o, MONDAY));
      const again = await code(tx, file(A, o, MONDAY));
      const quiet = await code(tx, sql`${file(A, o, MONDAY)} on conflict (tenant_id, user_id, message_type, period_start) where period_start is not null do nothing`);
      const next = await code(tx, file(A, o, "2026-12-14"));
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from staff_message where message_type = 'owner_weekly_summary'`);
      return { first, again, quiet, next, n: n.n };
    });
    expect(out).toEqual({ first: null, again: "23505", quiet: null, next: null, n: 2 });
  });

  it("the week is required, starts on a Monday, belongs to this type only and never changes", async () => {
    const out = await scenario(async (tx, as) => {
      await as(system());
      const o = userOf("owner").id;
      await tx.execute(file(A, o, MONDAY));
      return {
        missing: await code(tx, file(A, o, null)),
        tuesday: await code(tx, file(A, o, "2026-12-08")),
        otherType: await code(tx, file(A, o, MONDAY, "password_reset")),
        change: await code(tx, sql`update staff_message set period_start = '2026-12-14' where message_type = 'owner_weekly_summary'`),
      };
    });
    expect(out).toEqual({ missing: "23514", tuesday: "23514", otherType: "23514", change: "42501" });
  });

  it("no signed-in user files one, not even the owner", async () => {
    for (const role of ["owner", "branch_manager", "accountant"] as const) {
      const c = await scenario(async (tx, as) => {
        await as(staff(role));
        return code(tx, file(A, userOf(role).id, MONDAY));
      });
      expect(c, role).toBe("42501");
    }
  });

  it("is delivered to an active owner only, of the job's center only", async () => {
    const allowed = (c: RequestContext, t: Tenant, role: StaffRole) =>
      scenario(async (tx, as) => {
        await as(system(t));
        await tx.execute(file(t, userOf(role, t).id, MONDAY));
        const [m] = await rows<{ id: string }>(tx, sql`select id::text as id from staff_message where message_type = 'owner_weekly_summary'`);
        await as(c);
        return (await rows<{ recipient_allowed: boolean }>(tx, sql`select recipient_allowed from app_staff_message_recipient(${m.id})`)).map((r) => r.recipient_allowed);
      });
    expect(await allowed(system(), A, "owner")).toEqual([true]);
    expect(await allowed(system(), A, "branch_manager")).toEqual([false]);
    expect(await allowed(system(), A, "accountant")).toEqual([false]);
    expect(await allowed(system(A), B, "owner")).toEqual([]);
  });
});

type Measures = Record<string, string | number>;
const measure = (tx: Tx, week: string) =>
  rows<Measures>(tx, sql`select * from app_owner_weekly_summary_measures(${week}::date)`).then((r) => {
    expect(r).toHaveLength(1);
    return Object.fromEntries(Object.entries(r[0]).map(([k, v]) => [k, Number(v)])) as Record<string, number>;
  });
/** The `count` last complete weeks (their Mondays) of the center, newest first. */
const weeks = (tx: Tx, count: number) =>
  rows<{ d: string }>(
    tx,
    sql`select (date_trunc('week', now() at time zone t.time_zone)::date - 7 * n)::text as d
          from tenant t, generate_series(1, ${count}::int) n where t.id = app_current_tenant_id() order by n`,
  ).then((r) => r.map((x) => x.d));
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

describe("app_owner_weekly_summary_measures", () => {
  it("refuses every signed-in role, and any week that is not whole and past", async () => {
    for (const role of ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
      const c = await scenario(async (tx, as) => {
        await as(staff(role));
        return code(tx, sql`select * from app_owner_weekly_summary_measures(${MONDAY}::date)`);
      });
      expect(c, role).toBe("42501");
    }
    const out = await scenario(async (tx, as) => {
      await as(system());
      const [last] = await weeks(tx, 1);
      const call = (d: string | null) => code(tx, sql`select * from app_owner_weekly_summary_measures(${d}::date)`);
      return [await call(last), await call(addDays(last, 7)), await call(addDays(last, 1)), await call(null)];
    });
    expect(out).toEqual([null, "22023", "22023", "22023"]);
  });

  it("counts each week as the reports count it, and the week before as that week's own figures", async () => {
    let seen = { cash: 0, enrolments: 0, leavers: 0, marks: 0 };
    const out = await scenario(async (tx, as) => {
      // Seeded payments and leavers are all of this week: add payments at the edges of the last week (Sunday
      // 23:30 and Monday 00:00 local) and date the leavers back, one week each.
      await as(staff("owner"));
      const [e] = await rows<{ id: string; b: string }>(tx, sql`select id::text as id, branch_id::text as b from enrolment where status = 'active' order by id limit 1`);
      const [recent] = await weeks(tx, 1);
      for (const [day, time, amount] of [[recent, "00:00", 100_000], [addDays(recent, -1), "23:30", 20_000], [addDays(recent, 6), "23:30", 3_000], [addDays(recent, 7), "00:00", 700]] as const) {
        await tx.execute(sql`insert into payment (tenant_id, branch_id, enrolment_id, amount_vnd, method, paid_at, recorded_by, idempotency_key)
                             select ${A.id}, ${e.b}, ${e.id}, ${amount}, 'cash', (${day}::date + ${time}::time) at time zone time_zone, ${userOf("owner").id}, gen_random_uuid() from tenant where id = ${A.id}`);
      }
      await tx.execute(sql`alter table student_leaving disable trigger user`);
      await tx.execute(sql`alter table student_leaving no force row level security`);
      await tx.execute(sql`update student_leaving l set left_at = l.left_at - make_interval(weeks => x.n::int)
                             from (select id, row_number() over (order by seq) as n from student_leaving where tenant_id = ${A.id}) x where x.id = l.id`);
      await tx.execute(sql`alter table student_leaving force row level security`);

      await as(system());
      const list = await weeks(tx, 30);
      const got: Record<string, number>[] = [];
      for (const w of list) got.push(await measure(tx, w));

      const o = staff("owner");
      await as(o);
      const q = { branchIds: o.branchIds as string[], from: addDays(list.at(-1)!, -7).slice(0, 7), to: addDays(list[0], 6).slice(0, 7) };
      const news = (await listStudentReportItems(tx, o, { ...q, kind: "new" }, 5000)).items as { startDate: string }[];
      const left = (await listStudentReportItems(tx, o, { ...q, kind: "left" }, 5000)).items as { leftOn: string }[];
      const pay = await rows<{ d: string; v: string }>(
        tx,
        sql`select (p.paid_at at time zone t.time_zone)::date::text as d, sum(p.amount_vnd)::text as v
              from payment p join tenant t on t.id = p.tenant_id where p.voided_at is null group by 1`,
      );
      const att = await rows<{ d: string; m: number; p: number }>(
        tx,
        sql`select (s.starts_at at time zone t.time_zone)::date::text as d, count(*)::int as m,
                   (count(*) filter (where a.status in ('present', 'late')))::int as p
              from attendance a join class_session s on s.id = a.class_session_id join tenant t on t.id = s.tenant_id
              join class_enrolment ce on ce.id = a.class_enrolment_id
             where s.status <> 'cancelled' and ce.tag <> 'trial' group by 1`,
      );
      const inWeek = (d: string, w: string) => d >= w && d <= addDays(w, 6);
      const want = (w: string) => ({
        collected: pay.filter((x) => inWeek(x.d, w)).reduce((s, x) => s + Number(x.v), 0),
        enrolments: news.filter((x) => inWeek(x.startDate, w)).length,
        leavers: left.filter((x) => inWeek(x.leftOn, w)).length,
        marks: att.filter((x) => inWeek(x.d, w)).reduce((s, x) => s + x.m, 0),
        attended: att.filter((x) => inWeek(x.d, w)).reduce((s, x) => s + x.p, 0),
      });
      expect(got[0].collected_vnd).toBe(103_000);
      expect(got[0].collected_before_vnd).toBe(20_000);
      return list.map((w, i) => ({ w, got: got[i], want: want(w), wantBefore: want(addDays(w, -7)) }));
    }, ownerDb.db);
    for (const x of out) {
      expect({ w: x.w, collected: x.got.collected_vnd, enrolments: x.got.new_enrolments, leavers: x.got.leavers, marks: x.got.marks, attended: x.got.attended }).toEqual({ w: x.w, ...x.want });
      expect({ w: x.w, collected: x.got.collected_before_vnd, enrolments: x.got.new_enrolments_before, leavers: x.got.leavers_before, marks: x.got.marks_before, attended: x.got.attended_before }).toEqual({ w: x.w, ...x.wantBefore });
      seen = { cash: seen.cash + x.want.collected, enrolments: seen.enrolments + x.want.enrolments, leavers: seen.leavers + x.want.leavers, marks: seen.marks + x.want.marks };
    }
    // The seed has something to compare, so the equalities above are not all 0 = 0.
    expect(Object.entries(seen).filter(([, n]) => n === 0)).toEqual([]);
  });

  it("approvals equal the owner's inbox by type, with manual discounts on and off; overdue equals the alert measures; the other center is not counted", async () => {
    for (const t of [A, B]) {
      const { got, inbox, inboxOff, overdue } = await scenario(async (tx, as) => {
        await as(system(t));
        const [w] = await weeks(tx, 1);
        const got = await measure(tx, w);
        const [od] = await rows<{ v: string; n: number }>(tx, sql`select coalesce(sum(overdue_vnd), 0)::text as v, coalesce(sum(overdue_count), 0)::int as n from app_owner_alert_measures(null, 0)`);
        const o = staff("owner", t);
        await as(o);
        const list = await listOwnerApprovals({ tx, discountsEnabled: true }, o, {});
        const listOff = await listOwnerApprovals({ tx, discountsEnabled: false }, o, {});
        if (!list.ok || !listOff.ok) throw new Error("inbox refused");
        return { got, inbox: list.data.counts, inboxOff: listOff.data.counts, overdue: od };
      });
      // Flag off: the inbox shows no discount; the email service zeroes that figure (see weekly-summary-job.test.ts).
      expect(inboxOff.discount).toBe(0);
      expect({ ...inboxOff, discount: got.approvals_discount }).toEqual(inbox);
      expect({
        discount: got.approvals_discount,
        refund: got.approvals_refund,
        commission_statement: got.approvals_commission_statement,
        pay_statement: got.approvals_pay_statement,
        promotion_draft: got.approvals_promotion_draft,
      }).toEqual(inbox);
      expect([got.overdue_vnd, got.overdue_count]).toEqual([Number(overdue.v), overdue.n]);
    }
  });

  it("counts a pay period in review once per branch, as the inbox does", async () => {
    const out = await scenario(async (tx, as) => {
      const o = staff("owner");
      await as(o);
      const moved = await rows<{ id: string }>(
        tx,
        sql`update payroll_period p set status = 'in_review'
             where p.id = (select s.period_id from pay_statement s join payroll_period q on q.id = s.period_id
                            where s.status = 'draft' and q.status = 'open' limit 1) returning p.id::text as id`,
      );
      const list = await listOwnerApprovals({ tx, discountsEnabled: true }, o, {});
      await as(system());
      const [w] = await weeks(tx, 1);
      return { moved: moved.length, inbox: list.ok ? list.data.counts.pay_statement : -1, got: (await measure(tx, w)).approvals_pay_statement };
    });
    expect(out.moved).toBe(1);
    expect(out.got).toBeGreaterThan(0);
    expect(out.got).toBe(out.inbox);
  });

  it("returns numbers only, and the system actor still reads no pay statement or payment directly", async () => {
    const out = await scenario(async (tx, as) => {
      const cols = await rows<{ r: string }>(tx, sql`select pg_get_function_result('app_owner_weekly_summary_measures(date)'::regprocedure) as r`);
      await as(system());
      const [n] = await rows<{ s: number; p: number }>(tx, sql`select (select count(*)::int from pay_statement) as s, (select count(*)::int from payment) as p`);
      return { cols: cols[0].r, n };
    });
    expect(out.cols.replace(/^TABLE\(|\)$/g, "").split(", ").map((c) => c.split(" ")[1]).filter((ty) => ty !== "bigint" && ty !== "integer")).toEqual([]);
    expect(out.n).toEqual({ s: 0, p: 0 });
  });
});

describe("rollback of 0180", () => {
  it("deletes the summaries, restores 0179's state, and the up file re-applies it; 0179's chain runs it first", async () => {
    expect(ROLLBACK_0179.startsWith(ROLLBACK_0180)).toBe(true);
    expect(REAPPLY_0179.endsWith(REAPPLY_0180)).toBe(true);
    expect(DOWN_0180).toContain("DELETE FROM");
    const state = async (tx: postgres.TransactionSql) => ({
      column: (await tx`select count(*)::int as n from information_schema.columns where table_name = 'staff_message' and column_name = 'period_start'`)[0].n as number,
      fn: (await tx`select count(*)::int as n from pg_proc where proname = 'app_owner_weekly_summary_measures'`)[0].n as number,
      payRoles: (await tx`select string_agg(policyname || roles::text, ',' order by policyname) as r from pg_policies where tablename = 'pay_statement' and policyname like 'restricted_pay%select'`)[0].r as string,
      recipient: ((await tx`select prosrc as s from pg_proc where proname = 'app_staff_message_recipient'`)[0].s as string).includes("0180"),
      type: ((await tx`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'staff_message_message_type_check'`)[0].d as string).includes("owner_weekly_summary"),
      others: (await tx`select count(*)::int as n from staff_message where message_type <> 'owner_weekly_summary'`)[0].n as number,
    });
    let out: Awaited<ReturnType<typeof state>>[] = [];
    await owner
      .begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'system', true)`;
        await tx`insert into staff_message (tenant_id, message_type, user_id, period_start) values (${A.id}, 'owner_weekly_summary', ${userOf("owner").id}, ${MONDAY})`;
        const before = await state(tx);
        await tx.unsafe(ROLLBACK_0180);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0180);
        out = [before, down, await state(tx)];
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    const [before, down, up] = out;
    expect(before).toMatchObject({ column: 1, fn: 1, payRoles: "restricted_pay_owner_select{iem_owner},restricted_pay_select{iem_app}", recipient: true, type: true });
    expect(down).toMatchObject({ column: 0, fn: 0, payRoles: "restricted_pay_select{public}", recipient: false, type: false, others: before.others });
    expect(up).toEqual(before);
  });
});
