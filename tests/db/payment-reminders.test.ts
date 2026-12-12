// Payment reminders, the overdue reminder and escalation (issue #119, drizzle/0136_payment_reminders.sql,
// ADR 0011 §3g): the job's list (app_tuition_reminders_due), what the worker renders for the two
// tuition reminders and when they are no longer due (app_message_render_values), the escalation
// (app_follow_up_overdue_escalate) with its guard and notification, roles, tenant isolation and the
// rollback. Rolled-back transactions on the seeded database as the APP role.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { todayIn } from "@/lib/format/date";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0133, ROLLBACK_0133 } from "./rollback-0133";
import { CLEAR_0135, DOWN_0135, REAPPLY_0135, ROLLBACK_0135, UP_0135 } from "./rollback-0135";
import { CLEAR_0136, DOWN_0136, REAPPLY_0136, ROLLBACK_0136, UP_0136 } from "./rollback-0136";
import { DOWN_0137, REAPPLY_0137, ROLLBACK_0137, UP_0137 } from "./rollback-0137";
import { DOWN_0138, UP_0138 } from "./rollback-0138";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const rec = A.records;
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (t: Tenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});
// E1: an enrolment at branch 1 with an unpaid second instalment (the seed's payments).
const E1 = rec.enrolments.find((e) => e.id === rec.payments.find((p) => p.branchId === B1)!.enrolmentId)!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const ymd = (d: string) => d.replaceAll("-", "");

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
type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
async function sqlstate(tx: Tx, q: Q): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => sp.execute(q));
    return null;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "?";
  }
}
const noJobs: JobSender = { sendDeliver: async () => {} } as unknown as JobSender;

/** As the owner: moves the last unpaid instalment of the enrolment to `due`; returns what is open on it. */
async function lastUnpaidOn(tx: Tx, enrolmentId: string, due: string): Promise<number> {
  await setRequestContext(tx, staff("owner"));
  const items = await rows<{ id: string; amount_vnd: string; due_date: string }>(
    tx,
    sql`select id, amount_vnd, due_date::text from payment_schedule where enrolment_id = ${enrolmentId} and status = 'due' order by sequence`,
  );
  const { s } = (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`))[0];
  const body = items.map((x, i) => ({ id: x.id, dueDate: i === items.length - 1 ? due : x.due_date, amountVnd: Number(x.amount_vnd) }));
  await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
  const [o] = await rows<{ open: string | null }>(
    tx,
    sql`select sum(a.amount_vnd - a.paid_vnd - a.released_vnd)::text as open
          from app_payment_allocation_rows(array[${enrolmentId}]::uuid[]) a where a.status <> 'paid' and a.due_date = ${due}::date`,
  );
  return Number(o?.open ?? 0);
}

type Due = { message_type: string; enrolment_id: string; branch_id: string; student_id: string; occasion: string };
async function due(tx: Tx, asOf: string | null, t: Tenant = A): Promise<Due[]> {
  await setRequestContext(tx, system(t));
  const r = await rows<Due>(tx, sql`select * from app_tuition_reminders_due(${asOf}::date)`);
  await setRequestContext(tx, staff("owner", t));
  return r;
}
const forE1 = (r: Due[], type = "payment_reminder") => r.filter((x) => x.enrolment_id === E1.id && x.message_type === type).map((x) => x.occasion);

async function setting(tx: Tx, key: string, value: unknown) {
  await setRequestContext(tx, staff("owner"));
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}

type Rendered = { related_ok: boolean; student_name: string | null; course_name: string | null; amount_due_vnd: string | null; payment_due_date: string | null; cancelled: boolean };
async function fileAndRender(tx: Tx, type: "payment_reminder" | "overdue_reminder", occasion: string): Promise<{ id: string; render: () => Promise<Rendered> }> {
  await setRequestContext(tx, system());
  const id = (await enqueueMessage(tx, system(), { type, branchId: E1.branchId, studentId: E1.studentId, recipient: { kind: "student" }, relatedId: E1.id, occasion }, noJobs))!;
  const render = async () => {
    await setRequestContext(tx, system());
    const [v] = await rows<Rendered>(
      tx,
      sql`select related_ok, student_name, course_name, amount_due_vnd::text, payment_due_date::text, cancelled from app_message_render_values(${id})`,
    );
    await setRequestContext(tx, staff("owner"));
    return v;
  };
  await setRequestContext(tx, staff("owner"));
  return { id, render };
}

describe("app_tuition_reminders_due: payment reminders (AC1, AC6)", () => {
  it("one reminder for the latest reminder day reached, before the due date only", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const d = day(20);
      const open = await lastUnpaidOn(tx, E1.id, d);
      const at = async (n: number) => forE1(await due(tx, day(20 - n))).filter((o) => o.endsWith(ymd(d)));
      return { open, d15: await at(15), d14: await at(14), d10: await at(10), d7: await at(7), d5: await at(5), d3: await at(3), d1: await at(1), d0: await at(0), dm1: await at(-1) };
    });
    expect(r.open).toBeGreaterThan(0);
    const d = ymd(day(20));
    expect(r).toMatchObject({
      d15: [],
      d14: [`d14_${d}`],
      d10: [`d14_${d}`],
      d7: [`d7_${d}`],
      d5: [`d7_${d}`],
      d3: [`d3_${d}`],
      d1: [`d3_${d}`],
      d0: [],
      dm1: [],
    });
  });

  it("files each reminder once: a filed request is left out, and filing it again adds nothing", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const d = day(7);
      await lastUnpaidOn(tx, E1.id, d);
      const before = forE1(await due(tx, null));
      await setRequestContext(tx, system());
      const input = { type: "payment_reminder" as const, branchId: E1.branchId, studentId: E1.studentId, recipient: { kind: "student" as const }, relatedId: E1.id, occasion: `d7_${ymd(d)}` };
      const first = await enqueueMessage(tx, system(), input, noJobs);
      const again = await enqueueMessage(tx, system(), input, noJobs);
      const after = forE1(await due(tx, null));
      return { before, first, again, after };
    });
    expect(r.before).toContain(`d7_${ymd(day(7))}`);
    expect(r.first).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.again).toBeNull();
    expect(r.after).not.toContain(`d7_${ymd(day(7))}`);
  });

  it("follows the reminder days setting; an empty list or the type switched off sends none", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const d = day(10);
      await lastUnpaidOn(tx, E1.id, d);
      const pick = async () => forE1(await due(tx, null)).filter((o) => o.endsWith(ymd(d)));
      const dflt = await pick();
      await setting(tx, "messaging.payment_reminder_days_before", [10, 2]);
      const ten = await pick();
      await setting(tx, "messaging.payment_reminder_days_before", []);
      const none = await pick();
      await setting(tx, "messaging.payment_reminder_days_before", [14, 7, 3]);
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by) values (${A.id}, 'payment_reminder', false, ${staff("owner").userId})`);
      const off = await pick();
      return { dflt, ten, none, off };
    });
    const d = ymd(day(10));
    expect(r).toEqual({ dflt: [`d14_${d}`], ten: [`d10_${d}`], none: [], off: [] });
  });

  it("nothing once the instalment is paid", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const d = day(7);
      await lastUnpaidOn(tx, E1.id, d);
      const [{ balance }] = await rows<{ balance: string }>(tx, sql`select balance_vnd::text as balance from app_tuition_status_rows(array[${E1.id}]::uuid[])`);
      await tx.execute(sql`select * from app_record_payment(${E1.id}::uuid, ${balance}::bigint, 'cash', now(), null::text, false, ${randomUUID()}::uuid)`);
      return forE1(await due(tx, null));
    });
    expect(r).toEqual([]);
  });
});

describe("what the worker renders, and cancellation on payment (AC1, AC4)", () => {
  it("names the student, course, open amount and due date; a payment makes the reminder no longer due", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const d = day(7);
      const open = await lastUnpaidOn(tx, E1.id, d);
      const m = await fileAndRender(tx, "payment_reminder", `d7_${ymd(d)}`);
      const before = await m.render();
      const [{ balance }] = await rows<{ balance: string }>(tx, sql`select balance_vnd::text as balance from app_tuition_status_rows(array[${E1.id}]::uuid[])`);
      await tx.execute(sql`select * from app_record_payment(${E1.id}::uuid, ${balance}::bigint, 'cash', now(), null::text, false, ${randomUUID()}::uuid)`);
      const after = await m.render();
      const [facts] = await rows<{ student: string; course: string }>(
        tx,
        sql`select s.full_name as student, c.name as course from enrolment e join student s on s.id = e.student_id join course c on c.id = e.course_id where e.id = ${E1.id}`,
      );
      return { open, before, after, facts };
    });
    expect(r.before).toEqual({
      related_ok: true,
      student_name: r.facts.student,
      course_name: r.facts.course,
      amount_due_vnd: String(r.open),
      payment_due_date: day(7),
      cancelled: false,
    });
    expect(r.after).toMatchObject({ related_ok: true, amount_due_vnd: null, payment_due_date: null, cancelled: true });
  });

  it("is no longer due after the due date or when the instalment moved; a malformed occasion has no values", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await lastUnpaidOn(tx, E1.id, day(5));
      const moved = await fileAndRender(tx, "payment_reminder", `d7_${ymd(day(6))}`);
      const past = await fileAndRender(tx, "payment_reminder", `d3_${ymd(day(-1))}`);
      const odd = await fileAndRender(tx, "payment_reminder", "d7_20271340");
      const staffLike = await fileAndRender(tx, "payment_reminder", "");
      return { moved: await moved.render(), past: await past.render(), odd: await odd.render(), staffLike: await staffLike.render() };
    });
    expect(r.moved).toMatchObject({ cancelled: true, amount_due_vnd: null });
    expect(r.past).toMatchObject({ cancelled: true, amount_due_vnd: null });
    expect(r.odd).toMatchObject({ cancelled: false, amount_due_vnd: null, payment_due_date: null });
    // Occasion '' (a staff request): the next unpaid instalment.
    expect(r.staffLike.cancelled).toBe(false);
    expect(r.staffLike.payment_due_date).not.toBeNull();
  });

  it("is no longer due on the due date itself (defaults row 330), though the amount is still open", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const open = await lastUnpaidOn(tx, E1.id, day(0));
      const m = await fileAndRender(tx, "payment_reminder", `d3_${ymd(day(0))}`);
      return { open, rendered: await m.render() };
    });
    expect(r.open).toBeGreaterThan(0);
    expect(r.rendered).toMatchObject({ cancelled: true, amount_due_vnd: null, payment_due_date: null });
  });
});

describe("overdue reminder (AC2) and escalation (AC3)", () => {
  type Task = { id: string; assigned_user_id: string | null; escalated_at: string | null; overdue_since: string; version: number };
  const taskOf = async (tx: Tx) =>
    (await rows<Task>(tx, sql`select id, assigned_user_id, escalated_at::text, overdue_since::text, version from follow_up_task where enrolment_id = ${E1.id} and kind = 'overdue' and status = 'open'`))[0];
  async function overdueSince(tx: Tx, daysAgo: number) {
    await lastUnpaidOn(tx, E1.id, day(-daysAgo));
    await setRequestContext(tx, system());
    await tx.execute(sql`select * from app_follow_up_overdue_sync(null::date)`);
    await setRequestContext(tx, staff("owner"));
    return taskOf(tx);
  }
  const escalate = async (tx: Tx, asOf: string | null = null) => {
    await setRequestContext(tx, system());
    const r = await rows<{ follow_up_task_id: string; enrolment_id: string; previous_user_id: string | null; assigned_user_id: string; overdue_since: string }>(
      tx,
      sql`select follow_up_task_id, enrolment_id, previous_user_id, assigned_user_id, overdue_since::text from app_follow_up_overdue_escalate(${asOf}::date)`,
    );
    await setRequestContext(tx, staff("owner"));
    return r;
  };
  // The escalation target: the first active branch manager of the branch, by id.
  const firstManager = (tx: Tx) =>
    rows<{ id: string }>(
      tx,
      sql`select u.id from app_user u join user_branch ub on ub.user_id = u.id
           where u.role = 'branch_manager' and u.status = 'active' and ub.branch_id = ${E1.branchId} order by u.id limit 1`,
    );

  // With the default grace (payments.overdue_grace_days = 3) an instalment due N days ago became
  // overdue N - 4 days ago: 5 days ago = overdue since yesterday, inside the three-day window.
  it("one overdue reminder per episode, for an episode that became overdue in the last three days, with the overdue amount", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const task = await overdueSince(tx, 5);
      const now = forE1(await due(tx, null), "overdue_reminder");
      const later = forE1(await due(tx, day(3)), "overdue_reminder");
      const m = await fileAndRender(tx, "overdue_reminder", `od_${ymd(task.overdue_since)}`);
      const rendered = await m.render();
      const [od] = await rows<{ overdue_vnd: string; overdue_since: string }>(
        tx,
        sql`select overdue_vnd::text, overdue_since::text from app_tuition_overdue_rows(array[${E1.id}]::uuid[], null::date)`,
      );
      const afterFiled = forE1(await due(tx, null), "overdue_reminder");
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by) values (${A.id}, 'overdue_reminder', false, ${staff("owner").userId})`);
      return { task, now, later, rendered, od, afterFiled };
    });
    expect(r.task).toBeDefined();
    expect(r.task.overdue_since).toBe(day(-5));
    expect(r.now).toEqual([`od_${ymd(r.task.overdue_since)}`]);
    expect(r.later).toEqual([]);
    expect(r.rendered).toMatchObject({ cancelled: false, amount_due_vnd: r.od.overdue_vnd, payment_due_date: r.od.overdue_since });
    expect(r.afterFiled).toEqual([]);
  });

  it("the window follows when the debt became overdue: first overdue 2 days ago is in, 3 days ago is out", async () => {
    const at = (dueDaysAgo: number) =>
      inRollback(staff("owner"), async (tx) => {
        await overdueSince(tx, dueDaysAgo);
        return forE1(await due(tx, null), "overdue_reminder").length;
      });
    expect(await at(6)).toBe(1);
    expect(await at(7)).toBe(0);
  });

  it("go-live: a debt overdue for 60 days whose task opens today gets no overdue reminder, but is escalated", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const task = await overdueSince(tx, 60);
      const [{ opened }] = await rows<{ opened: string }>(
        tx,
        sql`select (created_at at time zone 'Asia/Ho_Chi_Minh')::date::text as opened from follow_up_task where id = ${task.id}`,
      );
      const reminders = forE1(await due(tx, null), "overdue_reminder");
      const escalated = (await escalate(tx)).filter((x) => x.enrolment_id === E1.id);
      return { task, opened, reminders, escalated };
    });
    expect(r.opened).toBe(TODAY);
    expect(r.task.overdue_since).toBe(day(-60));
    expect(r.reminders).toEqual([]);
    expect(r.escalated.map((x) => x.follow_up_task_id)).toEqual([r.task.id]);
  });

  it("an overdue reminder is no longer due once staff marked its task done (defaults row 332)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const task = await overdueSince(tx, 5);
      const m = await fileAndRender(tx, "overdue_reminder", `od_${ymd(task.overdue_since)}`);
      const before = await m.render();
      const staffAsk = await fileAndRender(tx, "overdue_reminder", "");
      await tx.execute(sql`update follow_up_task set status = 'done', version = version + 1 where id = ${task.id}`);
      return { before, after: await m.render(), staffAfter: await staffAsk.render() };
    });
    expect(r.before.cancelled).toBe(false);
    expect(r.after).toMatchObject({ cancelled: true, amount_due_vnd: null, payment_due_date: null });
    // A staff request (occasion '') is not tied to the episode's task: it goes while still overdue.
    expect(r.staffAfter.cancelled).toBe(false);
  });

  it("an overdue reminder is no longer due once nothing is overdue", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const task = await overdueSince(tx, 10);
      const m = await fileAndRender(tx, "overdue_reminder", `od_${ymd(task.overdue_since)}`);
      const [{ balance }] = await rows<{ balance: string }>(tx, sql`select balance_vnd::text as balance from app_tuition_status_rows(array[${E1.id}]::uuid[])`);
      await tx.execute(sql`select * from app_record_payment(${E1.id}::uuid, ${balance}::bigint, 'cash', now(), null::text, false, ${randomUUID()}::uuid)`);
      return { rendered: await m.render() };
    });
    expect(r.rendered).toMatchObject({ cancelled: true, amount_due_vnd: null });
  });

  it("escalates once: reassigned to the branch manager, stamped, one notification; not before the escalation day", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const early = await overdueSince(tx, 5);
      const notYet = (await escalate(tx)).filter((x) => x.enrolment_id === E1.id);
      const atDay = (await escalate(tx, day(2))).filter((x) => x.enrolment_id === E1.id);
      const task = await taskOf(tx);
      const second = (await escalate(tx, day(3))).filter((x) => x.enrolment_id === E1.id);
      const [mgr] = await firstManager(tx);
      const notes = await (async () => {
        await setRequestContext(tx, staff("branch_manager"));
        const n = await rows<{ kind: string; entity_type: string; entity_id: string }>(tx, sql`select kind, entity_type, entity_id::text from notification where entity_id = ${task.id}`);
        await setRequestContext(tx, staff("owner"));
        return n;
      })();
      const [audit] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'follow_up_task.escalated'`);
      return { early, notYet, atDay, task, second, mgr, notes, audit };
    });
    expect(r.notYet).toEqual([]);
    expect(r.atDay).toEqual([
      { follow_up_task_id: r.early.id, enrolment_id: E1.id, previous_user_id: r.early.assigned_user_id, assigned_user_id: r.mgr.id, overdue_since: r.early.overdue_since },
    ]);
    expect(r.task.assigned_user_id).toBe(r.mgr.id);
    expect(r.task.escalated_at).not.toBeNull();
    // The reassignment bumps the version: a task page loaded before the job gets a stale conflict.
    expect(r.task.version).toBe(r.early.version + 1);
    expect(r.second).toEqual([]);
    // The seed branch manager is the first active one of branch 1.
    expect(staff("branch_manager").userId).toBe(r.mgr.id);
    expect(r.notes).toEqual([{ kind: "tuition.overdue_escalated", entity_type: "follow_up_task", entity_id: r.early.id }]);
    // The job writes the audit entries (the definer returns the rows for them).
    expect(r.audit.n).toBe(0);
  });

  it("escalate days follow payments.overdue_escalate_days", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await overdueSince(tx, 5);
      await setting(tx, "payments.overdue_escalate_days", 4);
      return (await escalate(tx)).filter((x) => x.enrolment_id === E1.id).length;
    });
    expect(r).toBe(1);
  });

  it("staff cannot write escalated_at; they may still reassign an escalated task, which is not escalated again", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const task = await overdueSince(tx, 10);
      const set = await sqlstate(tx, sql`update follow_up_task set escalated_at = now() where id = ${task.id}`);
      await escalate(tx);
      const clear = await sqlstate(tx, sql`update follow_up_task set escalated_at = null where id = ${task.id}`);
      const change = await sqlstate(tx, sql`update follow_up_task set escalated_at = now() - interval '1 day' where id = ${task.id}`);
      const owner = staff("owner").userId!;
      const reassign = await sqlstate(tx, sql`update follow_up_task set assigned_user_id = ${owner}, version = version + 1 where id = ${task.id}`);
      const after = await taskOf(tx);
      const again = (await escalate(tx)).filter((x) => x.enrolment_id === E1.id);
      return { set, clear, change, reassign, after, again, owner };
    });
    // The app role has no UPDATE grant on the column at all (42501); the guard below covers definers.
    expect(r.set).toBe("42501");
    expect(r.clear).toBe("42501");
    expect(r.change).toBe("42501");
    expect(r.reassign).toBeNull();
    expect(r.after.assigned_user_id).toBe(r.owner);
    expect(r.after.escalated_at).not.toBeNull();
    expect(r.again).toEqual([]);
  });
});

describe("follow_up_task_guard (owner role, as a definer would run)", () => {
  it("refuses escalated_at outside the system actor, and any change once set (23514 follow_up_task_escalation)", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: Record<string, string> | undefined;
    const attempt = (tx: postgres.TransactionSql, q: string) =>
      tx
        .savepoint((sp) => sp.unsafe(q))
        .then(() => "ok")
        .catch((e: { code?: string; constraint_name?: string }) => `${e.code}:${e.constraint_name ?? ""}`);
    try {
      await pg.begin(async (tx) => {
        const o = staff("owner");
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${o.userId}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${o.branchIds.join(",")}, true)`;
        const [t] = await tx<{ id: string }[]>`select id from follow_up_task where status = 'open' limit 1`;
        const asUser = await attempt(tx, `update follow_up_task set escalated_at = now() where id = '${t.id}'`);
        await tx`select set_config('app.actor_type', 'system', true), set_config('app.user_id', '', true), set_config('app.role', '', true)`;
        const renewal = await attempt(tx, `update follow_up_task set escalated_at = now() where id = '${t.id}'`);
        out = { asUser, renewal };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out!.asUser).toBe("23514:follow_up_task_escalation");
    // The seed's open tasks are renewal tasks: never escalated (the CHECK, or the guard first).
    expect(out!.renewal).toMatch(/^23514:follow_up_task_escalat/);
  });
});

describe("roles and tenant isolation", () => {
  it("only the system actor lists reminders or escalates (42501 for every staff role)", async () => {
    const roles: StaffRole[] = ["owner", "branch_manager", "accountant", "sales", "teacher", "hr"];
    const r = await inRollback(staff("owner"), async (tx) => {
      const out: Record<string, (string | null)[]> = {};
      for (const role of roles) {
        await setRequestContext(tx, staff(role));
        out[role] = [
          await sqlstate(tx, sql`select * from app_tuition_reminders_due(null::date)`),
          await sqlstate(tx, sql`select * from app_follow_up_overdue_escalate(null::date)`),
          await sqlstate(tx, sql`select app_payment_reminder_offsets()`),
          await sqlstate(tx, sql`select * from app_message_tuition_values('payment_reminder', ${E1.id}::uuid, '', current_date)`),
        ];
      }
      return out;
    });
    for (const role of roles) expect(r[role], role).toEqual(["42501", "42501", "42501", "42501"]);
  });

  it("a center's job sees only its own enrolments, tasks and managers", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await lastUnpaidOn(tx, E1.id, day(7));
      const fromB = await due(tx, null, B);
      await setRequestContext(tx, system());
      await tx.execute(sql`select * from app_follow_up_overdue_sync(null::date)`);
      const escalatedA = await rows<{ enrolment_id: string; branch_id: string; assigned_user_id: string }>(tx, sql`select enrolment_id, branch_id, assigned_user_id from app_follow_up_overdue_escalate(null::date)`);
      await setRequestContext(tx, staff("owner"));
      const [ids] = await rows<{ enrolments: string[]; branches: string[]; users: string[] }>(
        tx,
        sql`select array(select id::text from enrolment) as enrolments, array(select id::text from branch) as branches, array(select id::text from app_user) as users`,
      );
      return { fromB, escalatedA, ids };
    });
    expect(r.fromB.some((x) => x.enrolment_id === E1.id)).toBe(false);
    for (const x of r.fromB) expect(r.ids.enrolments).not.toContain(x.enrolment_id);
    for (const x of r.escalatedA) {
      expect(r.ids.enrolments).toContain(x.enrolment_id);
      expect(r.ids.branches).toContain(x.branch_id);
      expect(r.ids.users).toContain(x.assigned_user_id);
    }
  });
});

describe("rollback of 0136 (drizzle/down/0136_payment_reminders.sql)", () => {
  it("refuses while a follow_up_task.escalated entry exists, then removes everything; REAPPLY_0136 restores it", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ col: boolean; fn: boolean; action: boolean; kind: boolean; render: boolean; link: boolean; notice: boolean; classChange: boolean }[]>`
          select exists (select 1 from information_schema.columns where table_name = 'follow_up_task' and column_name = 'escalated_at') as col,
                 exists (select 1 from pg_proc where proname = 'app_tuition_reminders_due') as fn,
                 (select pg_get_constraintdef(oid) like '%''follow_up_task.escalated''%' from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''tuition.overdue_escalated''%' from pg_constraint where conname = 'notification_kind_check') as kind,
                 (select prosrc like '%app_message_tuition_values%' from pg_proc where proname = 'app_message_render_values') as render,
                 (select prosrc like '%''payment_reminder''%' from pg_proc where proname = 'app_portal_link_create') as link,
                 (select prosrc like '%app_schedule_notice_student_items%' from pg_proc where proname = 'app_message_render_values') as notice,
                 (select pg_get_function_result(oid) like '%previous_class_name%' and prosrc like '%app_class_change_first_session%'
                    from pg_proc where proname = 'app_message_render_values') as "classChange"`
      )[0];
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // 0137 (#450) and 0138 (#112) are newer: rolled back first (ROLLBACK_0137 runs 0138's), as db:rollback would
        await tx.unsafe(ROLLBACK_0137);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'follow_up_task.escalated', 'follow_up_task')`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0136))
          .then(() => "ran")
          .catch((err: Error) => (/remove them by hand before rolling back 0136/.test(err.message) ? "refused" : err.message));
        await tx.unsafe(CLEAR_0136);
        await tx.unsafe(DOWN_0136);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0136);
        const up = await state(tx);
        out = { before, refused, down, up };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    // notice, classChange: 0136 replaces 0135's app_message_render_values (0133's schedule_notice
    // branch and 0135's class_change branch and previous_class_name column kept) and its down
    // script restores 0135's body.
    const on = { col: true, fn: true, action: true, kind: true, render: true, link: true, notice: true, classChange: true };
    expect(out!.before).toEqual(on);
    expect(out!.refused).toBe("refused");
    expect(out!.down).toEqual({ col: false, fn: false, action: false, kind: false, render: false, link: false, notice: true, classChange: true });
    expect(out!.up).toEqual(on);
    // 0137 (#450, idx 106) is newer and replaces 0136's app_message_render_values: ROLLBACK_0136
    // runs it first and REAPPLY_0136 re-applies it last.
    expect(ROLLBACK_0136).toBe(`${ROLLBACK_0137}\n${CLEAR_0136}\n${DOWN_0136}`);
    expect(REAPPLY_0136).toBe(`${UP_0136}\n${REAPPLY_0137}`);
    // 0135 (#378, idx 104) is older: ROLLBACK_0135 runs 0136's first and REAPPLY_0135 re-applies
    // it last; every older chain reaches 0136 only through 0135 (once).
    expect(ROLLBACK_0135).toBe(`${ROLLBACK_0136}\n${CLEAR_0135}\n${DOWN_0135}`);
    expect(REAPPLY_0135).toBe(`${UP_0135}\n${REAPPLY_0136}`);
    expect(ROLLBACK_0133.split(DOWN_0136).length).toBe(2);
    expect(REAPPLY_0133.split(UP_0136).length).toBe(2);
    expect(ROLLBACK_0133.split(DOWN_0137).length).toBe(2);
    expect(REAPPLY_0133.split(UP_0137).length).toBe(2);
    // 0138 (#112, idx 107) is reached once, only through 0137.
    expect(ROLLBACK_0136.split(DOWN_0138).length).toBe(2);
    expect(REAPPLY_0136.split(UP_0138).length).toBe(2);
    expect(ROLLBACK_0133.split(DOWN_0138).length).toBe(2);
    expect(REAPPLY_0133.split(UP_0138).length).toBe(2);
  });
});
