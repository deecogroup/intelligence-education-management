// The stored overdue state and the per-enrolment overdue sync (issue #257, drizzle/0073_overdue_state.sql)
// against the seeded database as the APP role (and the owner role for the rollback). Every case rolls back.
// - The state never drifts from the one money rule: after a battery of writes (schedules, payments,
//   voids, corrections, refunds, transfers, enrolment status changes, grace setting changes), the
//   stored oldest unpaid due date equals app_payment_allocation_rows for EVERY enrolment of both
//   tenants, and "overdue today" from the state equals app_tuition_overdue_rows.
// - Row security of enrolment_overdue_state per role, branch and tenant; no app writes; internal
//   functions closed to the app role; the app role still never inserts overdue tasks.
// - app_follow_up_overdue_sync_enrolments: that enrolment only, sales included, rights and limits;
//   a void opens a task again.
// - The overdue page (keyset, buckets, sales) and the ledger's overdue filter and columns.
// - Concurrency: no tenant-wide lock; the daily job never waits for a payment (try-lock) and a
//   payment never waits for the job unless the job is deciding that same enrolment.
// - Rollback round trip.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0073, UP_0073 } from "./rollback-0073";
import { REAPPLY_0075, ROLLBACK_0075 } from "./rollback-0075";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const seeded = (role: StaffRole, t = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const systemCtx = (t = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const NOW = new Date(Date.now() - 3600_000).toISOString();
const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(d);
const TODAY = localDay(new Date());
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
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
type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: Q): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string };
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

/** Active, priced enrolments of tenant A without a schedule (as the owner), by branch. */
async function unscheduled(tx: Tx): Promise<{ id: string; branch_id: string; price: string }[]> {
  await as(tx, seeded("owner"));
  return rows(
    tx,
    sql`select e.id, e.branch_id, (select ep.agreed_price_vnd from enrolment_price ep where ep.enrolment_id = e.id order by ep.revision desc limit 1)::text as price
          from enrolment e
         where e.status = 'active'
           and not exists (select 1 from payment_schedule s where s.enrolment_id = e.id)
           and exists (select 1 from enrolment_price ep where ep.enrolment_id = e.id)
         order by e.id`,
  );
}
/** Replaces the schedule of an enrolment by instalments on the given dates (as the caller), adding up to the price. */
async function schedule(tx: Tx, enrolmentId: string, dues: string[]): Promise<number[]> {
  const { price } = await one<{ price: string }>(tx, sql`select agreed_price_vnd::text as price from enrolment_price where enrolment_id = ${enrolmentId} order by revision desc limit 1`);
  const total = Number(price);
  const part = Math.floor(total / dues.length);
  const amounts = dues.map((_, i) => (i === dues.length - 1 ? total - part * (dues.length - 1) : part));
  const { s } = await one<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`);
  const body = dues.map((d, i) => ({ dueDate: d, amountVnd: amounts[i] }));
  await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
  return amounts;
}
async function pay(tx: Tx, enrolmentId: string, amount: number): Promise<string> {
  const r = await one<{ payment_id: string }>(
    tx,
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${NOW}::timestamptz, null::text, true, ${randomUUID()}::uuid)`,
  );
  return r.payment_id;
}
const voidPayment = (tx: Tx, paymentId: string) => tx.execute(sql`select * from app_void_payment(${paymentId}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);

type Drift = { id: string; rule: string | null; stored: string | null };
/** Every enrolment of the context's tenant whose stored state differs from the rule (read as its owner). */
async function drift(tx: Tx, t = A): Promise<{ money: Drift[]; overdue: { id: string; since: string; side: string }[]; follows: number }> {
  await as(tx, seeded("owner", t));
  const money = await rows<Drift>(
    tx,
    sql`with r as (select a.enrolment_id, min(a.due_date) as d
                     from app_payment_allocation_rows(array(select id from enrolment)) a
                    where a.status <> 'paid' group by a.enrolment_id)
        select coalesce(r.enrolment_id, s.enrolment_id) as id, r.d::text as rule, s.oldest_unpaid_due_date::text as stored
          from r full join enrolment_overdue_state s on s.enrolment_id = r.enrolment_id
         where r.d is distinct from s.oldest_unpaid_due_date`,
  );
  const overdue = await rows<{ id: string; since: string; side: string }>(
    tx,
    sql`with rule as (select o.enrolment_id as id, o.overdue_since as since
                        from app_tuition_overdue_rows(array(select id from enrolment), null::date) o),
             st as (select s.enrolment_id as id, s.oldest_unpaid_due_date as since from enrolment_overdue_state s
                     where s.enrolment_status = 'active' and s.oldest_unpaid_due_date < app_tuition_overdue_before(null::date))
        (select id, since::text, 'rule only' as side from rule except select id, since::text, 'rule only' from st)
        union all
        (select id, since::text, 'state only' from st except select id, since::text, 'state only' from rule)`,
  );
  const { n } = await one<{ n: number }>(
    tx,
    sql`select count(*)::int as n from enrolment_overdue_state s join enrolment e on e.id = s.enrolment_id
         where (s.branch_id, s.enrolment_status) is distinct from (e.branch_id, e.status)`,
  );
  return { money, overdue, follows: n };
}
const clean = { money: [], overdue: [], follows: 0 };

describe("the stored state never drifts from the money rule (#257 AC2)", () => {
  it("matches the rule for every seeded enrolment of both tenants as migrated and seeded", async () => {
    const a = await inRollback(seeded("owner"), (tx) => drift(tx));
    const b = await inRollback(seeded("owner", B), (tx) => drift(tx, B));
    expect(a).toEqual(clean);
    expect(b).toEqual(clean);
  });

  it("matches after a battery of writes: schedules, payments, voids, corrections, refunds, transfers, status changes, grace", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const steps: Record<string, Awaited<ReturnType<typeof drift>>> = {};
      const ran: string[] = [];
      const free = await unscheduled(tx);
      expect(free.length).toBeGreaterThanOrEqual(4);
      const [e1, e2, e3, e4] = free;
      await as(tx, seeded("owner"));
      // Schedules: overdue, partly due, all in the future.
      const a1 = await schedule(tx, e1.id, [addDays(TODAY, -60), addDays(TODAY, -20), addDays(TODAY, 30)]);
      const a2 = await schedule(tx, e2.id, [addDays(TODAY, -5), addDays(TODAY, 40)]);
      await schedule(tx, e3.id, [addDays(TODAY, 10), addDays(TODAY, 70)]);
      await schedule(tx, e4.id, [addDays(TODAY, -90), addDays(TODAY, -45), addDays(TODAY, -1)]);
      steps.schedules = await drift(tx);
      // Payments: part of the first instalment, then the rest of it; an overpayment.
      await as(tx, seeded("owner"));
      const p1 = await pay(tx, e1.id, Math.floor(a1[0] / 2));
      steps.partPayment = await drift(tx);
      await as(tx, seeded("owner"));
      const p2 = await pay(tx, e1.id, a1[0] - Math.floor(a1[0] / 2));
      const p3 = await pay(tx, e2.id, a2[0] + a2[1] + 100_000);
      steps.payments = await drift(tx);
      // Void and correct.
      await as(tx, seeded("owner"));
      await voidPayment(tx, p2);
      steps.void = await drift(tx);
      await as(tx, seeded("owner"));
      await tx.execute(sql`select * from app_correct_payment(${p3}::uuid, 'Sai số tiền (mẫu)', ${a2[0]}::bigint, 'cash', ${NOW}::timestamptz, null::text, false, ${randomUUID()}::uuid)`);
      steps.correct = await drift(tx);
      // Payment as sales on their branch, a voided one by the accountant.
      const salesE = [e1, e2, e3, e4].find((e) => e.branch_id === B2);
      if (salesE) {
        await as(tx, seeded("sales"));
        await pay(tx, salesE.id, 50_000);
        ran.push("sales");
      }
      await as(tx, seeded("accountant"));
      await voidPayment(tx, p1);
      steps.otherRoles = await drift(tx);
      // A refund requested and approved by a second person, releasing value.
      await as(tx, seeded("owner"));
      const target = e4.branch_id === B1 ? e4 : e1.branch_id === B1 ? e1 : null;
      if (target) {
        await pay(tx, target.id, 300_000);
        const r = await one<{ refund_id: string }>(
          tx,
          sql`select refund_id from app_request_refund(${target.id}::uuid, 100_000::bigint, 200_000::bigint, null::integer, false,
                ${TODAY}::date, 'Gia đình chuyển nhà (mẫu)', null::text, null::timestamptz, ${randomUUID()}::uuid)`,
        );
        await as(tx, seeded("branch_manager"));
        await tx.execute(sql`select * from app_decide_refund(${r.refund_id}::uuid, true, 'cash', ${NOW}::timestamptz, null::text)`);
        ran.push("refund");
      }
      steps.refund = await drift(tx);
      // A transfer to another course (ends the old enrolment, carries money in).
      await as(tx, seeded("owner"));
      const course = await one<{ course_id: string }>(
        tx,
        sql`select cb.course_id from course_branch cb join enrolment e on e.id = ${e3.id}
             where cb.branch_id = e.branch_id and cb.course_id <> e.course_id limit 1`,
      );
      if (course) {
        await pay(tx, e3.id, 200_000);
        await tx.execute(sql`select * from app_transfer_enrolment(${e3.id}::uuid, ${course.course_id}::uuid, ${e3.branch_id}::uuid, ${TODAY}::date,
          ${TODAY}::date, null::integer, null::bigint, null::uuid, 200_000::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`);
        ran.push("transfer");
      }
      steps.transfer = await drift(tx);
      // Status changes straight on the enrolment (cascade keeps branch and status).
      await as(tx, seeded("owner"));
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${e4.id}`);
      steps.cancel = await drift(tx);
      await as(tx, seeded("owner"));
      await tx.execute(sql`update enrolment set status = 'active' where id = ${e4.id}`);
      steps.reactivate = await drift(tx);
      // The grace setting moves "overdue today" but not the stored date.
      for (const grace of [0, 30, 60]) {
        await as(tx, seeded("owner"));
        await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_grace_days', ${JSON.stringify(grace)}::jsonb)
                             on conflict (tenant_id, key) do update set value = excluded.value`);
        steps[`grace${grace}`] = await drift(tx);
      }
      // Schedule moved again by a later edit, after payments.
      await as(tx, seeded("owner"));
      await schedule(tx, e1.id, [addDays(TODAY, -3), addDays(TODAY, -2)]);
      steps.reschedule = await drift(tx);
      // What the state holds for the cancelled-then-active enrolment.
      await as(tx, seeded("owner"));
      const e4State = await one<{ status: string; branch_id: string }>(tx, sql`select enrolment_status as status, branch_id from enrolment_overdue_state where enrolment_id = ${e4.id}`);
      const states = await one<{ n: number }>(tx, sql`select count(*)::int as n from enrolment_overdue_state`);
      return { steps, e4State, e4, ran, states: states.n };
    });
    for (const [step, d] of Object.entries(out.steps)) expect({ step, ...d }).toEqual({ step, ...clean });
    expect(out.e4State).toEqual({ status: "active", branch_id: out.e4.branch_id });
    expect(out.ran.sort()).toEqual(["refund", "sales", "transfer"]);
    expect(out.states).toBeGreaterThanOrEqual(4);
  });

  it("the daily job repairs a state changed behind its back (it stays the full reconciler)", async () => {
    // Tampering needs the owner role (the app role has SELECT only): a raw owner connection, as the
    // system actor of tenant A, in a rolled-back transaction.
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: { before: { id: string; d: string }[]; after: { id: string; d: string }[]; tampered: string[] } | undefined;
    try {
      await s.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'system', true),
                        set_config('app.branch_ids', ${[B1, B2].join(",")}, true)`;
        const state = () => tx<{ id: string; d: string }[]>`select enrolment_id as id, oldest_unpaid_due_date::text as d from enrolment_overdue_state where enrolment_status = 'active' order by 1`;
        const before = await state();
        const [x, y] = before;
        await tx`update enrolment_overdue_state set oldest_unpaid_due_date = '2001-01-01' where enrolment_id = ${x.id}`;
        await tx`delete from enrolment_overdue_state where enrolment_id = ${y.id}`;
        const tampered = (await state()).map((r) => `${r.id}:${r.d}`);
        await tx`select * from app_follow_up_overdue_sync(null::date)`;
        out = { before, after: await state(), tampered };
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out!.before.length).toBeGreaterThanOrEqual(2);
    expect(out!.tampered).not.toEqual(out!.before.map((r) => `${r.id}:${r.d}`));
    expect(out!.after).toEqual(out!.before);
  });
});

describe("row security of enrolment_overdue_state (as iem_app)", () => {
  it("tuition roles read their branches only; HR, teachers and the other tenant read nothing", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const free = await unscheduled(tx);
      await as(tx, seeded("owner"));
      const e1 = free.find((e) => e.branch_id === B1)!;
      const e2 = free.find((e) => e.branch_id === B2)!;
      await schedule(tx, e1.id, [addDays(TODAY, -10)]);
      await schedule(tx, e2.id, [addDays(TODAY, -10)]);
      const seen: Record<string, string[]> = {};
      for (const role of ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
        await as(tx, seeded(role));
        seen[role] = [...new Set((await rows<{ b: string }>(tx, sql`select branch_id as b from enrolment_overdue_state`)).map((r) => r.b))].sort();
      }
      await as(tx, seeded("owner", B));
      seen.otherTenant = (await rows<{ t: string }>(tx, sql`select tenant_id as t from enrolment_overdue_state where tenant_id = ${A.id}`)).map((r) => r.t);
      await as(tx, systemCtx());
      seen.systemAppRole = (await rows<{ b: string }>(tx, sql`select branch_id as b from enrolment_overdue_state`)).map((r) => r.b);
      return seen;
    });
    expect(out.owner).toEqual([B1, B2].sort());
    expect(out.branch_manager).toEqual([B1]);
    expect(out.accountant).toEqual([B1, B2].sort());
    expect(out.sales).toEqual([B2]);
    expect(out.hr).toEqual([]);
    expect(out.teacher).toEqual([]);
    expect(out.otherTenant).toEqual([]);
    // The app role as the system actor reads no tuition (only the job's definers do).
    expect(out.systemAppRole).toEqual([]);
  });

  it("the app role cannot write the state, call the internal functions or insert an overdue task", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const [e] = await unscheduled(tx);
      await as(tx, seeded("owner"));
      const r: Record<string, PgFailure> = {};
      r.insert = await fails(tx, sql`insert into enrolment_overdue_state (tenant_id, enrolment_id, branch_id, enrolment_status, oldest_unpaid_due_date)
                                     values (${A.id}, ${e.id}, ${e.branch_id}, 'active', '2020-01-01')`);
      await schedule(tx, e.id, [addDays(TODAY, -10)]);
      r.update = await fails(tx, sql`update enrolment_overdue_state set oldest_unpaid_due_date = '2099-01-01' where enrolment_id = ${e.id}`);
      r.delete = await fails(tx, sql`delete from enrolment_overdue_state where enrolment_id = ${e.id}`);
      r.refresh = await fails(tx, sql`select app_enrolment_overdue_state_refresh(array[${e.id}]::uuid[], false)`);
      r.lock = await fails(tx, sql`select app_enrolment_money_lock(${A.id}::uuid, array[${e.id}]::uuid[], false)`);
      r.apply = await fails(tx, sql`select * from app_follow_up_overdue_apply(array[${e.id}]::uuid[], ${TODAY}::date, ${TODAY}::date)`);
      r.trigger = await fails(tx, sql`select app_enrolment_overdue_state_sync()`);
      for (const role of ["owner", "sales"] as const) {
        await as(tx, seeded(role));
        const st = await one<{ student_id: string; branch_id: string }>(tx, sql`select student_id, branch_id from enrolment where id = ${e.id}`);
        if (!st) continue;
        r[`task_${role}`] = await fails(tx, sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, due_on, overdue_since)
                                                values (${A.id}, ${st.branch_id}, ${e.id}, ${st.student_id}, 'overdue', ${TODAY}, ${addDays(TODAY, -10)})`);
      }
      return r;
    });
    for (const k of ["insert", "update", "delete", "refresh", "lock", "apply", "trigger"]) expect({ k, code: out[k].code }).toEqual({ k, code: "42501" });
    expect(out.task_owner).toMatchObject({ code: "42501", constraint: "follow_up_task_kind" });
  });
});

describe("app_follow_up_overdue_sync_enrolments (#257 AC1)", () => {
  /** e1 at branch 1, e2 at branch 2 (sales), both 20 days overdue, each with an open task from the job. */
  async function setup(tx: Tx) {
    const free = await unscheduled(tx);
    const e1 = free.find((e) => e.branch_id === B1)!;
    const e2 = free.find((e) => e.branch_id === B2)!;
    await as(tx, seeded("owner"));
    const a1 = await schedule(tx, e1.id, [addDays(TODAY, -20), addDays(TODAY, 40)]);
    const a2 = await schedule(tx, e2.id, [addDays(TODAY, -20), addDays(TODAY, 40)]);
    await as(tx, systemCtx());
    await tx.execute(sql`select * from app_follow_up_overdue_sync(null::date)`);
    await as(tx, seeded("owner"));
    const task = async (id: string) =>
      one<{ id: string; status: string; assigned_user_id: string | null }>(tx, sql`select id, status, assigned_user_id from follow_up_task where enrolment_id = ${id} and kind = 'overdue' and status = 'open'`);
    return { e1, e2, a1, a2, t1: await task(e1.id), t2: await task(e2.id) };
  }
  const syncFor = (ids: string[]) =>
    sql`select follow_up_task_id, enrolment_id, branch_id, change from app_follow_up_overdue_sync_enrolments(array[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[])`;
  type Change = { follow_up_task_id: string; enrolment_id: string; branch_id: string; change: string };

  it("a salesperson's payment closes that enrolment's task, even one assigned to someone else; other enrolments untouched", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const s = await setup(tx);
      // The task of e2 goes to the owner (works at every branch): sales do not see it as the app role.
      await tx.execute(sql`update follow_up_task set assigned_user_id = ${seeded("owner").userId}, version = version + 1 where id = ${s.t2.id}`);
      await as(tx, seeded("sales"));
      const visibleToSales = await rows(tx, sql`select id from follow_up_task where id = ${s.t2.id}`);
      await pay(tx, s.e2.id, s.a2[0]);
      const changes = await rows<Change>(tx, syncFor([s.e2.id, s.e1.id]));
      await as(tx, seeded("owner"));
      const status = await one<{ s1: string; s2: string }>(
        tx,
        sql`select (select status from follow_up_task where id = ${s.t1.id}) as s1, (select status from follow_up_task where id = ${s.t2.id}) as s2`,
      );
      return { s, visibleToSales, changes, status };
    });
    expect(out.visibleToSales).toEqual([]);
    expect(out.changes).toEqual([{ follow_up_task_id: out.s.t2.id, enrolment_id: out.s.e2.id, branch_id: B2, change: "closed" }]);
    expect(out.status).toEqual({ s1: "open", s2: "closed" });
  });

  it("a void makes the enrolment overdue again and opens a new task; a second call changes nothing", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const s = await setup(tx);
      await as(tx, seeded("branch_manager"));
      const p = await pay(tx, s.e1.id, s.a1[0]);
      const closed = await rows<Change>(tx, syncFor([s.e1.id]));
      await voidPayment(tx, p);
      const reopened = await rows<Change>(tx, syncFor([s.e1.id]));
      const again = await rows<Change>(tx, syncFor([s.e1.id]));
      const open = await rows<{ id: string; overdue_since: string; created_by: string | null }>(
        tx,
        sql`select id, overdue_since::text, created_by from follow_up_task where enrolment_id = ${s.e1.id} and kind = 'overdue' and status = 'open'`,
      );
      return { s, closed, reopened, again, open };
    });
    expect(out.closed.map((c) => c.change)).toEqual(["closed"]);
    expect(out.reopened.map((c) => [c.change, c.enrolment_id])).toEqual([["created", out.s.e1.id]]);
    expect(out.again).toEqual([]);
    expect(out.open).toEqual([{ id: out.reopened[0].follow_up_task_id, overdue_since: addDays(TODAY, -20), created_by: seeded("branch_manager").userId }]);
  });

  it("refuses HR and teachers; ignores other branches and the other tenant; at most 1000 ids", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const s = await setup(tx);
      await as(tx, seeded("owner"));
      // Both cleared, so a sync with rights would close both tasks.
      await pay(tx, s.e1.id, s.a1[0]);
      await pay(tx, s.e2.id, s.a2[0]);
      const r: Record<string, unknown> = {};
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, seeded(role));
        r[role] = await fails(tx, syncFor([s.e1.id]));
      }
      await as(tx, seeded("branch_manager")); // branch 1 only
      r.manager = await rows<Change>(tx, syncFor([s.e2.id]));
      await as(tx, seeded("sales")); // branch 2 only
      r.sales = await rows<Change>(tx, syncFor([s.e1.id]));
      await as(tx, seeded("owner", B));
      r.otherTenant = await rows<Change>(tx, syncFor([s.e1.id, s.e2.id]));
      await as(tx, seeded("owner"));
      r.tooMany = await fails(tx, sql`select * from app_follow_up_overdue_sync_enrolments(array(select gen_random_uuid() from generate_series(1, 1001)))`);
      r.empty = await rows<Change>(tx, sql`select * from app_follow_up_overdue_sync_enrolments('{}'::uuid[])`);
      r.unknown = await rows<Change>(tx, syncFor([randomUUID()]));
      r.both = (await rows<Change>(tx, syncFor([s.e1.id, s.e2.id]))).map((c) => c.change);
      return r;
    });
    expect(out.hr).toMatchObject({ code: "42501", constraint: "follow_up_sync_role" });
    expect(out.teacher).toMatchObject({ code: "42501", constraint: "follow_up_sync_role" });
    expect(out.manager).toEqual([]);
    expect(out.sales).toEqual([]);
    expect(out.otherTenant).toEqual([]);
    expect(out.tooMany).toMatchObject({ code: "54000" });
    expect(out.empty).toEqual([]);
    expect(out.unknown).toEqual([]);
    expect(out.both).toEqual(["closed", "closed"]);
  });
});

describe("overdue page and ledger (#257 AC2, AC3)", () => {
  type Page = { enrolment_id: string; branch_id: string; overdue_vnd: string; overdue_since: string; days_overdue: number; instalment_count: number };
  const page = (branches: string[] | null, min: number | null, max: number | null, after: [string, string] | null, limit: number) =>
    sql`select enrolment_id, branch_id, overdue_vnd::text, overdue_since::text, days_overdue, instalment_count
          from app_tuition_overdue_page(${branches ? sql`array[${sql.join(branches.map((b) => sql`${b}`), sql`, `)}]::uuid[]` : sql`null::uuid[]`},
                                        ${min}::integer, ${max}::integer, ${after?.[0] ?? null}::date, ${after?.[1] ?? null}::uuid, ${limit}::integer)`;

  it("pages by keyset exactly like the rule over every enrolment; buckets and branches filter; bad input refused", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const free = await unscheduled(tx);
      await as(tx, seeded("owner"));
      let n = 0;
      for (const e of free.slice(0, 6)) await schedule(tx, e.id, [addDays(TODAY, -(5 + 13 * n++)), addDays(TODAY, 50)]);
      const rule = await rows<Page>(
        tx,
        sql`select enrolment_id, branch_id, overdue_vnd::text, overdue_since::text, days_overdue, instalment_count
              from app_tuition_overdue_rows(array(select id from enrolment where status = 'active'), null::date)
             order by overdue_since, enrolment_id`,
      );
      const whole = await rows<Page>(tx, page(null, null, null, null, 1000));
      const paged: Page[] = [];
      let after: [string, string] | null = null;
      for (let i = 0; i < 50; i++) {
        const p: Page[] = await rows<Page>(tx, page([B1, B2], null, null, after, 2));
        paged.push(...p);
        if (p.length < 2) break;
        after = [p[1].overdue_since, p[1].enrolment_id];
      }
      const mid = await rows<Page>(tx, page(null, 8, 30, null, 1000));
      const b1 = await rows<Page>(tx, page([B1], null, null, null, 1000));
      await as(tx, seeded("branch_manager"));
      const manager = await rows<Page>(tx, page([B1, B2], null, null, null, 1000));
      await as(tx, seeded("hr"));
      const hr = await rows<Page>(tx, page([B1, B2], null, null, null, 1000));
      await as(tx, seeded("owner"));
      const bad = [
        await fails(tx, page(null, null, null, null, 0)),
        await fails(tx, page(null, null, null, null, 1001)),
        await fails(tx, sql`select * from app_tuition_overdue_page(null, null, null, '2026-01-01'::date, null::uuid, 10)`),
        await fails(tx, sql`select * from app_tuition_overdue_page(array[null]::uuid[], null, null, null, null, 10)`),
        await fails(tx, page(null, 9, 3, null, 10)),
        await fails(tx, page(null, -1, null, null, 10)),
      ].map((f) => [f.code, f.constraint]);
      return { rule, whole, paged, mid, b1, manager, hr, bad };
    });
    expect(out.rule.length).toBeGreaterThanOrEqual(6);
    expect(out.whole).toEqual(out.rule);
    expect(out.paged).toEqual(out.rule);
    expect(out.mid).toEqual(out.rule.filter((r) => r.days_overdue >= 8 && r.days_overdue <= 30));
    expect(out.b1).toEqual(out.rule.filter((r) => r.branch_id === B1));
    expect(out.manager).toEqual(out.rule.filter((r) => r.branch_id === B1));
    expect(out.hr).toEqual([]);
    for (const b of out.bad) expect(b).toEqual(["22023", "tuition_overdue_page"]);
  });

  it("sales see only enrolments with a task of theirs", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const free = await unscheduled(tx);
      const e2 = free.filter((e) => e.branch_id === B2);
      await as(tx, seeded("owner"));
      for (const e of e2.slice(0, 2)) await schedule(tx, e.id, [addDays(TODAY, -15)]);
      await as(tx, seeded("sales"));
      const before = await rows<Page>(tx, page([B2], null, null, null, 1000));
      await as(tx, systemCtx());
      await tx.execute(sql`select * from app_follow_up_overdue_sync(null::date)`);
      await as(tx, seeded("sales"));
      const after = await rows<Page>(tx, page([B2], null, null, null, 1000));
      const mine = await rows<{ enrolment_id: string }>(tx, sql`select distinct enrolment_id from follow_up_task where kind = 'overdue' and status <> 'closed'`);
      return { before: before.map((r) => r.enrolment_id), after: after.map((r) => r.enrolment_id).sort(), mine: mine.map((r) => r.enrolment_id).sort() };
    });
    expect(out.before.filter((id) => !out.mine.includes(id))).toEqual([]);
    expect(out.after).toEqual(out.mine.filter((id) => out.after.includes(id)));
    expect(out.after.length).toBeGreaterThanOrEqual(1);
  });

  it("the ledger's 'overdue' status matches the rule (OR with tuition statuses) and its rows carry the overdue figures", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const free = await unscheduled(tx);
      await as(tx, seeded("owner"));
      for (const e of free.slice(0, 3)) await schedule(tx, e.id, [addDays(TODAY, -25), addDays(TODAY, 25)]);
      type L = { enrolment_id: string; status: string; overdue_vnd: string | null; overdue_since: string | null };
      const ledger = (statuses: Q) =>
        rows<L>(tx, sql`select enrolment_id, status, overdue_vnd::text, overdue_since::text from app_tuition_ledger(null, ${statuses}, null, null, null, null, null, null, null, null, 10000)`);
      const rule = await rows<{ enrolment_id: string; overdue_vnd: string; overdue_since: string }>(
        tx,
        sql`select enrolment_id, overdue_vnd::text, overdue_since::text from app_tuition_overdue_rows(array(select id from enrolment), null::date)`,
      );
      const all = await ledger(sql`null::text[]`);
      const overdue = await ledger(sql`array['overdue']::text[]`);
      const overdueOrPaid = await ledger(sql`array['overdue', 'paid']::text[]`);
      const totals = await one<{ n: number }>(tx, sql`select row_count::int as n from app_tuition_ledger_totals(null, array['overdue']::text[], null, null, null, null, null)`);
      return { rule, all, overdue, overdueOrPaid, totals };
    });
    const ruleIds = out.rule.map((r) => r.enrolment_id).sort();
    expect(ruleIds.length).toBeGreaterThanOrEqual(3);
    expect(out.overdue.map((r) => r.enrolment_id).sort()).toEqual(ruleIds);
    expect(out.totals.n).toBe(ruleIds.length);
    expect(out.overdueOrPaid.map((r) => r.enrolment_id).sort()).toEqual(
      out.all.filter((r) => r.status === "paid" || ruleIds.includes(r.enrolment_id)).map((r) => r.enrolment_id).sort(),
    );
    const byId = new Map(out.rule.map((r) => [r.enrolment_id, r]));
    for (const r of out.all) {
      const o = byId.get(r.enrolment_id);
      expect({ id: r.enrolment_id, vnd: r.overdue_vnd, since: r.overdue_since }).toEqual({ id: r.enrolment_id, vnd: o?.overdue_vnd ?? null, since: o?.overdue_since ?? null });
    }
  });
});

describe("concurrency: no tenant-wide lock (#257 AC1)", () => {
  /** Runs fn in its own connection's transaction, held open until release() is called; rolled back. */
  function hold(c: RequestContext, fn: (tx: Tx) => Promise<unknown>) {
    let release!: () => void;
    let ready!: (v: unknown) => void;
    let failed!: (e: unknown) => void;
    const started = new Promise<unknown>((res, rej) => {
      ready = res;
      failed = rej;
    });
    const done = withTenant(
      c,
      async (tx) => {
        ready(await fn(tx));
        await new Promise<void>((r) => (release = r));
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) failed(e);
    });
    return { started, release: () => release?.(), done };
  }

  it("the per-enrolment sync does not wait for the old tenant lock held elsewhere", async () => {
    const h = hold(systemCtx(), (tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"follow_up_overdue:" + A.id}, 0))`));
    await h.started;
    try {
      const out = await inRollback(seeded("sales"), async (tx) => {
        await tx.execute(sql`set local lock_timeout = '300ms'`);
        const e = A.records.enrolments.find((x) => x.branchId === B2)!;
        return rows(tx, sql`select * from app_follow_up_overdue_sync_enrolments(array[${e.id}]::uuid[])`);
      });
      expect(Array.isArray(out)).toBe(true);
    } finally {
      h.release();
      await h.done;
    }
  });

  it("the daily job skips an enrolment a payment is changing, never waits, and does the rest", async () => {
    // Overdue candidates as seeded (the seed has instalments due in the past).
    const candidates = await inRollback(systemCtx(), async (tx) =>
      (await rows<{ id: string }>(tx, sql`select st.enrolment_id as id from enrolment_overdue_state st
                                           where st.enrolment_status = 'active' and st.oldest_unpaid_due_date < app_tuition_overdue_before(null::date)
                                             and not exists (select 1 from follow_up_task t where t.enrolment_id = st.enrolment_id and t.kind = 'overdue' and t.status <> 'closed')
                                           order by 1`)).map((r) => r.id),
    );
    // The app role as system reads no state: ask as the owner.
    const ownerCandidates = await inRollback(seeded("owner"), async (tx) =>
      (await rows<{ id: string }>(tx, sql`select st.enrolment_id as id from enrolment_overdue_state st
                                           where st.enrolment_status = 'active' and st.oldest_unpaid_due_date < app_tuition_overdue_before(null::date)
                                             and not exists (select 1 from follow_up_task t where t.enrolment_id = st.enrolment_id and t.kind = 'overdue' and t.status <> 'closed')
                                           order by 1`)).map((r) => r.id),
    );
    expect(candidates).toEqual([]);
    expect(ownerCandidates.length).toBeGreaterThanOrEqual(1);
    const busy = ownerCandidates[0];
    // A "payment" in progress on `busy`: its money lock held by another connection.
    const h = hold(seeded("owner"), (tx) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"payment_schedule:" + A.id + ":" + busy}, 0))`));
    await h.started;
    try {
      const created = await inRollback(systemCtx(), async (tx) => {
        await tx.execute(sql`set local lock_timeout = '300ms'`);
        return rows<{ enrolment_id: string; change: string }>(tx, sql`select enrolment_id, change from app_follow_up_overdue_sync(null::date)`);
      });
      expect(created.map((c) => c.enrolment_id)).not.toContain(busy);
      expect(created.filter((c) => c.change === "created").map((c) => c.enrolment_id).sort()).toEqual(ownerCandidates.filter((id) => id !== busy));
    } finally {
      h.release();
      await h.done;
    }
  });

  it("a payment does not wait for a running daily job unless the job is deciding that same enrolment", async () => {
    const ids = await inRollback(seeded("owner"), async (tx) => {
      const cand = (await rows<{ id: string }>(tx, sql`select st.enrolment_id as id from enrolment_overdue_state st
                     where st.enrolment_status = 'active' and st.oldest_unpaid_due_date < app_tuition_overdue_before(null::date)
                       and not exists (select 1 from follow_up_task t where t.enrolment_id = st.enrolment_id and t.kind = 'overdue' and t.status <> 'closed')
                     order by 1`)).map((r) => r.id);
      const quiet = (await rows<{ id: string }>(tx, sql`select e.id from enrolment e where e.status = 'active'
                       and exists (select 1 from enrolment_price p where p.enrolment_id = e.id)
                       and not exists (select 1 from enrolment_overdue_state st where st.enrolment_id = e.id) order by 1 limit 1`)).map((r) => r.id);
      return { cand, quiet };
    });
    expect(ids.cand.length).toBeGreaterThanOrEqual(1);
    expect(ids.quiet).toHaveLength(1);
    // The job runs on another connection and stays uncommitted (holding its candidates' locks).
    const h = hold(systemCtx(), (tx) => tx.execute(sql`select * from app_follow_up_overdue_sync(null::date)`));
    await h.started;
    try {
      const out = await inRollback(seeded("owner"), async (tx) => {
        await tx.execute(sql`set local lock_timeout = '300ms'`);
        const quiet = await pay(tx, ids.quiet[0], 10_000).then(() => "paid", (e) => (e as { cause?: { code?: string } }).cause?.code ?? "error");
        const busy = await tx
          .transaction((sp) => pay(sp as unknown as Tx, ids.cand[0], 10_000))
          .then(() => "paid", (e) => (e as { cause?: { code?: string } }).cause?.code ?? "error");
        return { quiet, busy };
      });
      expect(out.quiet).toBe("paid");
      // 55P03 lock_not_available: the job holds that enrolment's money lock until it commits.
      expect(out.busy).toBe("55P03");
    } finally {
      h.release();
      await h.done;
    }
  });
});

describe("lock-table use: bulk writes take no advisory lock per new enrolment (#257 review B1)", () => {
  const advisory = async (tx: Tx) =>
    (await one<{ n: number }>(tx, sql`select count(*)::int as n from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`)).n;

  // 60 s: 1,500 inserts that, in a full run, also wait behind the rollback suites' transactions
  // (every rollback chain starts with 0129's down script, which locks enrolment until it ends).
  it("an import of 1,500 enrolments with prices in 500-row batches holds no advisory lock per enrolment and leaves no drift", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const owner = seeded("owner").userId;
      const [{ student_id, course_id }] = await rows<{ student_id: string; course_id: string }>(
        tx,
        sql`select e.student_id, e.course_id from enrolment e where e.branch_id = ${B1} and e.status = 'active' order by e.id limit 1`,
      );
      const [job] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B1}, ${owner}, 'enrolments', 'imports/bulk.xlsx', 'bulk.xlsx', '{a}', 1500, 'validated') returning id`,
      );
      await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
      const before = await advisory(tx);
      const ids: string[] = [];
      for (let i = 0; i < 3; i++) {
        const got = await rows<{ id: string }>(
          tx,
          sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, status, source, import_job_id)
              select ${A.id}, ${B1}, ${student_id}, ${course_id}, '2025-01-06'::date + g, 'active', 'import', ${job.id}
                from generate_series(1, 500) g
              returning id`,
        );
        ids.push(...got.map((r) => r.id));
      }
      for (let i = 0; i < ids.length; i += 500) {
        await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd, created_by)
            select ${A.id}, ${B1}, x.id, 1, 3000000, ${owner} from unnest(${`{${ids.slice(i, i + 500).join(",")}}`}::uuid[]) x(id)`);
      }
      const during = await advisory(tx);
      const drifted = await drift(tx);
      // Two of them get a schedule with an instalment already due (the schedule definer locks those two).
      for (const id of ids.slice(0, 2)) await schedule(tx, id, [addDays(TODAY, -40), addDays(TODAY, 20)]);
      const stored = await rows<{ enrolment_id: string; d: string }>(
        tx,
        sql`select enrolment_id, oldest_unpaid_due_date::text as d from enrolment_overdue_state
             where enrolment_id = any(${`{${ids.join(",")}}`}::uuid[]) order by enrolment_id`,
      );
      return { before, during, drifted, stored, scheduled: ids.slice(0, 2).sort(), after: await drift(tx) };
    });
    expect(out.during - out.before).toBeLessThanOrEqual(2);
    expect(out.drifted).toEqual(clean);
    expect(out.stored).toEqual(out.scheduled.map((id) => ({ enrolment_id: id, d: addDays(TODAY, -40) })));
    expect(out.after).toEqual(clean);
  }, 60_000);

  it("a payment on an existing enrolment re-takes the writer's money lock: one advisory lock per enrolment, not two", async () => {
    const out = await inRollback(seeded("owner"), async (tx) => {
      const free = (await unscheduled(tx)).filter((e) => e.branch_id === B1).slice(0, 3);
      for (const e of free) await schedule(tx, e.id, [addDays(TODAY, -40), addDays(TODAY, 20)]);
      for (const e of free) await pay(tx, e.id, 1000);
      const keys = await one<{ n: number }>(
        tx,
        sql`select count(*)::int as n from pg_locks l
             where l.locktype = 'advisory' and l.pid = pg_backend_pid()
               and ((l.classid::bigint << 32) | l.objid::bigint) in
                   (select hashtextextended('payment_schedule:' || ${A.id} || ':' || x, 0) & x'ffffffffffffffff'::bigint
                      from unnest(${`{${free.map((e) => e.id).join(",")}}`}::text[]) x)`,
      );
      return { n: free.length, held: keys.n, total: await advisory(tx), drift: await drift(tx) };
    });
    expect(out.n).toBe(3);
    expect(out.held).toBe(3);
    expect(out.drift).toEqual(clean);
  });

  it("the backfill of section 7 takes no advisory lock and writes the state of every enrolment of both tenants", async () => {
    const backfill = UP_0073.slice(UP_0073.indexOf("-- ===== 7. Backfill"));
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out = new Error("not run") as { locks: number; a: number; b: number } | Error;
    try {
      await s.begin(async (tx) => {
        try {
          await tx`alter table enrolment_overdue_state no force row level security`;
          await tx`delete from enrolment_overdue_state`;
          await tx.unsafe(backfill);
          const [{ locks }] = await tx<{ locks: number }[]>`select count(*)::int as locks from pg_locks where locktype = 'advisory' and pid = pg_backend_pid()`;
          const counts = await tx<{ tenant_id: string; n: number }[]>`select tenant_id, count(*)::int as n from enrolment_overdue_state group by tenant_id`;
          const n = (id: string) => counts.find((c) => c.tenant_id === id)?.n ?? 0;
          out = { locks, a: n(A.id), b: n(B.id) };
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
    if (out instanceof Error) throw out;
    expect(out.locks).toBe(0);
    expect(out.a).toBeGreaterThan(0);
    expect(out.b).toBeGreaterThan(0);
    // The written state equals the rule: same count as the migrated database (checked for drift above).
    const live = await inRollback(seeded("owner"), async (tx) =>
      (await one<{ n: number }>(tx, sql`select count(*)::int as n from enrolment_overdue_state`)).n,
    );
    expect(out.a).toBe(live);
  });
});

describe("rollback of 0073 (drizzle/down/0073_overdue_state.sql)", () => {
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
  const catalog = async (tx: postgres.TransactionSql) =>
    tx<{ k: string; v: string }[]>`
      select 'fn:' || p.oid::regprocedure::text as k, md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, '') as v
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
      union all
      select 'pol:' || tablename || '.' || policyname, md5(coalesce(qual, '') || '|' || coalesce(with_check, '') || '|' || permissive || '|' || cmd) || roles::text
        from pg_policies where schemaname = 'public'
      union all
      select 'con:' || conrelid::regclass::text || '.' || conname, md5(pg_get_constraintdef(oid))
        from pg_constraint where connamespace = 'public'::regnamespace
      union all
      select 'trg:' || tgrelid::regclass::text || '.' || tgname, md5(pg_get_triggerdef(oid)) from pg_trigger where not tgisinternal
      union all
      select 'rel:' || c.oid::regclass::text, c.relkind::text || c.relrowsecurity::text || c.relforcerowsecurity::text || coalesce(c.relacl::text, '')
        from pg_class c where c.relnamespace = 'public'::regnamespace
      order by 1`;

  it("removes the state, its triggers and functions, restores the 0050/0044/0067 bodies, and the up file restores 0073 exactly", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0075); // newest first: 0077 (students report, #169) and 0075 (sales targets, #150), re-applied last
      const before = await catalog(tx);
      await tx.unsafe(DOWN_0073);
      const down = await catalog(tx);
      const [sync] = await tx<{ src: string }[]>`select pg_get_functiondef('app_follow_up_overdue_sync(date)'::regprocedure) as src`;
      await tx.unsafe(UP_0073);
      const up = await catalog(tx);
      // The backfill ran again: one row per enrolment with something unpaid, as the triggers keep it.
      await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'system', true),
                      set_config('app.branch_ids', ${[B1, B2].join(",")}, true)`;
      const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from enrolment_overdue_state`;
      await tx.unsafe(REAPPLY_0075); // 0075, then 0077
      return { before, down, sync: sync.src, up, n };
    });
    if (out instanceof Error) throw out;
    const keys = (c: { k: string }[]) => c.map((x) => x.k);
    expect(keys(out.down).filter((k) => /overdue_state|overdue_page|overdue_apply|money_lock|overdue_before|sync_enrolments|follow_up_task_owner_insert/.test(k))).toEqual([]);
    expect(keys(out.down)).toContain("fn:app_follow_up_overdue_sync(date)");
    expect(out.sync).toContain("follow_up_overdue:");
    expect(keys(out.before).filter((k) => !keys(out.down).includes(k)).length).toBeGreaterThan(20);
    expect(out.up).toEqual(out.before);
    expect(out.n).toBeGreaterThanOrEqual(1);
  });
});
