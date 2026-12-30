// Payment schedule editing (issue #83, migration 0036), against the seeded database as the APP
// role (iem_app) unless stated otherwise. Tests run in rolled-back transactions, except the
// concurrency tests, which commit on an enrolment without a schedule and remove what they wrote
// again as the owner role.
// * app_replace_payment_schedule() is the only writer of payment_schedule: the whole schedule
//   at once, adding up to the current agreed price (AC2), at most payments.max_instalments rows,
//   kept rows updated in place; an instalment with payments (by the allocation rule of 0038,
//   oldest first) is never removed nor lowered below what was paid, while the payments do not
//   cover the whole new schedule (AC3); optimistic concurrency on a stamp.
// * app_payment_schedule_status() flags a schedule that no longer matches the price (AC4); since
//   0038 (#84) payments name no instalment, so a mismatch does not block taking money.
// * Roles: owner, branch manager, accountant and sales of the branch (setting
//   payments.schedule_roles); teacher and HR 42501; another branch 23503 (AC6).
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withSystemActor, withTenant } from "@/db/tenant";
import {
  getPaymentSchedule,
  getPaymentScheduleStatus,
  paymentScheduleErrorFigures,
  replacePaymentSchedule,
} from "@/modules/records/payments";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { centerYear } from "./relative-dates";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userId = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds = [B1, B2]): RequestContext => ({
  tenantId: A.id,
  userId: userId(role),
  role,
  branchIds,
});
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const PRICE1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!.agreedPriceVnd;
const FIRST1 = PAY1.instalments[0].amountVnd; // paid in full by the seed payment
const SECOND1 = PAY1.instalments[1].amountVnd;
const EMPTY_STAMP = "d41d8cd98f00b204e9800998ecf8427e"; // md5('')
/** A manual branch-1 enrolment with a price and no schedule or payments (concurrency tests). */
const FREE = A.records.enrolments.find(
  (e) => e.branchId === B1 && e.source === "manual" && e.agreedPriceVnd >= 100_000 && !A.records.payments.some((p) => p.enrolmentId === e.id),
)!;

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
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db ?? app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

type PgFailure = { code?: string; constraint?: string; message: string; detail?: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string; detail?: string } };
    const c = err.cause ?? (err as unknown as { message: string; code?: string; constraint_name?: string; detail?: string });
    return { code: c.code, constraint: c.constraint_name, message: c.message, detail: c.detail };
  }
  throw new Error("expected the statement to fail");
}

type Item = { id?: string | null; dueDate: string; amountVnd: number };
type Replaced = { schedule_stamp: string; instalment_count: number; total_vnd: string; added: number; changed: number; removed: number; branch_id: string };
const replace = (enrolmentId: string, stamp: string, items: unknown) =>
  sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${stamp}, ${JSON.stringify(items)}::jsonb)`;
const stampOf = async (tx: Tx, enrolmentId: string) =>
  (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`))[0].s;
type Row = { id: string; sequence: number; due_date: string; amount_vnd: string; status: string; version: number; created_by: string | null };
const plan = (tx: Tx, enrolmentId: string, all = false) =>
  rows<Row>(
    tx,
    sql`select id, sequence, due_date::text, amount_vnd, status, version, created_by from payment_schedule
         where enrolment_id = ${enrolmentId} ${all ? sql`` : sql`and status = 'due'`} order by status desc, sequence`,
  );
const record = (enrolmentId: string, amount: number, opts: { allow?: boolean; key?: string } = {}) =>
  sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
        ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, ${opts.allow ?? true}::boolean,
        ${opts.key ?? crypto.randomUUID()}::uuid)`;
async function setSetting(tx: Tx, key: string, value: unknown): Promise<void> {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}
/** The seeded PAY1 schedule as input items (kept ids). */
async function seeded(tx: Tx): Promise<{ stamp: string; rows: Row[]; items: Item[] }> {
  const r = await plan(tx, PAY1.enrolmentId);
  return {
    stamp: await stampOf(tx, PAY1.enrolmentId),
    rows: r,
    items: r.map((x) => ({ id: x.id, dueDate: x.due_date, amountVnd: Number(x.amount_vnd) })),
  };
}

describe("app_replace_payment_schedule: saving (AC2)", () => {
  it.each([
    ["owner", [B1, B2]],
    ["branch_manager", [B1]],
    ["accountant", [B1, B2]],
    ["sales", [B1]],
  ] as const)("%s keeps, changes, adds and removes instalments in one save", async (role, branches) => {
    const r = await inRollback(ctx(role, [...branches]), async (tx) => {
      const s = await seeded(tx);
      // Keep 1 unchanged, split 2 into a changed 2 and a new 3.
      const half = Math.floor(SECOND1 / 2);
      const [out] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [
          s.items[0],
          { id: s.items[1].id, dueDate: "2027-03-01", amountVnd: half },
          { dueDate: "2027-04-01", amountVnd: SECOND1 - half },
        ]),
      );
      return { before: s.rows, out, after: await plan(tx, PAY1.enrolmentId), stamp: await stampOf(tx, PAY1.enrolmentId) };
    });
    expect(r.out).toMatchObject({ instalment_count: 3, total_vnd: String(PRICE1), added: 1, changed: 1, removed: 0, branch_id: B1 });
    expect(r.out.schedule_stamp).toBe(r.stamp);
    expect(r.stamp).not.toBe(EMPTY_STAMP);
    expect(r.after.map((x) => [x.id === r.before[0].id, x.id === r.before[1].id, x.sequence, x.due_date, Number(x.amount_vnd), x.version])).toEqual([
      [true, false, 1, r.before[0].due_date, FIRST1, 1],
      [false, true, 2, "2027-03-01", Math.floor(SECOND1 / 2), 2],
      [false, false, 3, "2027-04-01", SECOND1 - Math.floor(SECOND1 / 2), 1],
    ]);
    expect(r.after[2].created_by).toBe(userId(role));
  });

  it("left-out instalments are cancelled; positions are re-numbered (moved through the unique index)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      // Void the seed payment first: a new instalment before a paid one would take its money
      // (payment_schedule_below_paid; tested under AC3).
      for (const p of await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId} and voided_at is null`)) {
        await rows(tx, sql`select * from app_void_payment(${p.id}::uuid, 'Nhập sai')`);
      }
      const newFirst = { dueDate: s.items[0].dueDate, amountVnd: 1000 };
      // New instalment first (same date as the first one), then the first one, then the rest.
      const [out] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [newFirst, s.items[0], { dueDate: s.items[1].dueDate, amountVnd: SECOND1 - 1000 }]),
      );
      return { s, out, all: await plan(tx, PAY1.enrolmentId, true) };
    });
    expect(r.out).toMatchObject({ added: 2, changed: 1, removed: 1, instalment_count: 3 });
    const due = r.all.filter((x) => x.status === "due");
    expect(due.map((x) => x.sequence)).toEqual([1, 2, 3]);
    expect(due[1].id).toBe(r.s.rows[0].id); // the first one moved to position 2
    expect(r.all.filter((x) => x.status === "cancelled").map((x) => x.id)).toEqual([r.s.rows[1].id]);
  });

  it("an unchanged save writes nothing and keeps the stamp", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      const [out] = await rows<Replaced>(tx, replace(PAY1.enrolmentId, s.stamp, s.items));
      return { s, out };
    });
    expect(r.out).toMatchObject({ added: 0, changed: 0, removed: 0, schedule_stamp: r.s.stamp });
  });

  it("refuses amounts that do not add up to the agreed price, with both figures in DETAIL", async () => {
    const r = await inRollback(ctx("sales", [B1]), async (tx) => {
      const s = await seeded(tx);
      const more = await fails(tx, replace(PAY1.enrolmentId, s.stamp, [s.items[0], { ...s.items[1], amountVnd: SECOND1 + 1 }]));
      const less = await fails(tx, replace(PAY1.enrolmentId, s.stamp, [s.items[0]]));
      return { more, less };
    });
    expect(r.more).toMatchObject({ code: "23514", constraint: "payment_schedule_sum_mismatch", detail: `agreed_price_vnd=${PRICE1} total_vnd=${PRICE1 + 1}` });
    expect(r.less).toMatchObject({ code: "23514", constraint: "payment_schedule_sum_mismatch", detail: `agreed_price_vnd=${PRICE1} total_vnd=${FIRST1}` });
    expect(paymentScheduleErrorFigures({ cause: { detail: r.more.detail } })).toEqual({ agreedPriceVnd: PRICE1, totalVnd: PRICE1 + 1 });
  });

  it("at most payments.max_instalments instalments (default 6); a malformed setting raises 22023", async () => {
    const split = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        dueDate: `2027-0${i + 1}-01`,
        amountVnd: i === 0 ? PRICE1 - (n - 1) * 1000 : 1000,
      }));
    const r = await inRollback(ctx("owner"), async (tx) => {
      const stamp = await stampOf(tx, FREE.id);
      const six = (await rows<Replaced>(tx, replace(FREE.id, stamp, split(6))))[0];
      const seven = await fails(tx, replace(FREE.id, six.schedule_stamp, split(7)));
      await setSetting(tx, "payments.max_instalments", 2);
      const three = await fails(tx, replace(FREE.id, six.schedule_stamp, split(3)));
      const two = (await rows<Replaced>(tx, replace(FREE.id, six.schedule_stamp, split(2))))[0];
      const bad: Record<string, PgFailure> = {};
      for (const v of [0, 100, 2.5, "3", [3]]) {
        await setSetting(tx, "payments.max_instalments", v);
        bad[JSON.stringify(v)] = await fails(tx, replace(FREE.id, two.schedule_stamp, split(1)));
      }
      return { six, seven, three, two, bad };
    });
    expect(r.six).toMatchObject({ instalment_count: 6, added: 6 });
    expect(r.seven).toMatchObject({ code: "23514", constraint: "payment_schedule_max_instalments" });
    expect(r.three).toMatchObject({ code: "23514", constraint: "payment_schedule_max_instalments" });
    expect(r.two).toMatchObject({ instalment_count: 2, added: 2, removed: 6 });
    for (const [v, f] of Object.entries(r.bad)) expect(f.code, v).toBe("22023");
  });

  it("validates the input shape, dates, amounts, order and ids", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      const [other] = await rows<{ id: string }>(tx, sql`select id from payment_schedule where enrolment_id = ${PAY2.enrolmentId} limit 1`);
      const go = (items: unknown) => fails(tx, replace(PAY1.enrolmentId, s.stamp, items));
      const ok2 = s.items[1];
      return {
        notArray: await go({ a: 1 }),
        extraKey: await go([s.items[0], { ...ok2, note: "x" }]),
        badId: await go([s.items[0], { ...ok2, id: "x" }]),
        badDate: await go([s.items[0], { ...ok2, dueDate: "2027-02-30" }]),
        dateFormat: await go([s.items[0], { ...ok2, dueDate: "01/02/2027" }]),
        fraction: await go([s.items[0], { ...ok2, amountVnd: 1.5 }]),
        stringAmount: await go([s.items[0], { ...ok2, amountVnd: String(SECOND1) }]),
        zero: await go([s.items[0], { ...ok2, amountVnd: 0 }]),
        huge: await go([s.items[0], { ...ok2, amountVnd: 1_000_000_000_000 }]),
        year: await go([s.items[0], { ...ok2, dueDate: "2100-01-01" }]),
        order: await go([{ ...s.items[0], dueDate: "2099-01-01" }, ok2]),
        twice: await go([s.items[0], { ...ok2, id: s.items[0].id }]),
        otherEnrolment: await go([s.items[0], { ...ok2, id: other.id }]),
        unknown: await go([s.items[0], { ...ok2, id: crypto.randomUUID() }]),
      };
    });
    for (const k of ["notArray", "extraKey", "badId", "badDate", "dateFormat", "fraction", "stringAmount", "twice"] as const) {
      expect(r[k], k).toMatchObject({ code: "22023", constraint: "payment_schedule_input" });
    }
    expect(r.zero).toMatchObject({ code: "23514", constraint: "payment_schedule_amount_vnd_check" });
    expect(r.huge).toMatchObject({ code: "23514", constraint: "payment_schedule_amount_vnd_check" });
    expect(r.year).toMatchObject({ code: "23514", constraint: "payment_schedule_due_date_check" });
    expect(r.order).toMatchObject({ code: "23514", constraint: "payment_schedule_due_date_order" });
    expect(r.otherEnrolment).toMatchObject({ code: "23503", constraint: "payment_schedule_fk" });
    expect(r.unknown).toMatchObject({ code: "23503", constraint: "payment_schedule_fk" });
  });

  it("a cancelled instalment cannot be kept (23503); an enrolment without a price cannot get a schedule", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      const [out] = await rows<Replaced>(tx, replace(PAY1.enrolmentId, s.stamp, [s.items[0], { dueDate: s.items[1].dueDate, amountVnd: SECOND1 }]));
      const revived = await fails(tx, replace(PAY1.enrolmentId, out.schedule_stamp, [s.items[0], s.items[1]]));
      const student = A.records.students.find((x) => x.branchId === B1 && x.status === "lead")!;
      const course = A.records.courses.find((c) => c.branchIds.includes(B1))!;
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${student.id}, ${course.id}, '2027-01-04') returning id`,
      );
      const noPrice = await fails(tx, replace(e.id, EMPTY_STAMP, [{ dueDate: "2027-01-04", amountVnd: 1000 }]));
      const status = await getPaymentScheduleStatus(tx, [e.id]);
      return { revived, noPrice, status };
    });
    expect(r.revived).toMatchObject({ code: "23503", constraint: "payment_schedule_fk" });
    expect(r.noPrice).toMatchObject({ code: "23514", constraint: "payment_schedule_no_price" });
    expect(r.status).toEqual([expect.objectContaining({ match: "no_price", agreedPriceVnd: null, instalmentCount: 0, stamp: EMPTY_STAMP })]);
  });

  it("a stale stamp is refused (40001 payment_schedule_stale)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      await rows(tx, replace(PAY1.enrolmentId, s.stamp, [s.items[0], { ...s.items[1], dueDate: "2027-05-01" }]));
      return fails(tx, replace(PAY1.enrolmentId, s.stamp, s.items));
    });
    expect(r).toMatchObject({ code: "40001", constraint: "payment_schedule_stale" });
  });
});

describe("instalments with payments (AC3)", () => {
  it("cannot be removed, nor lowered below what was paid; may rise; voided payments do not count", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const s = await seeded(tx);
      const removed = await fails(tx, replace(PAY1.enrolmentId, s.stamp, [{ dueDate: s.items[0].dueDate, amountVnd: FIRST1 }, s.items[1]]));
      const lowered = await fails(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [{ ...s.items[0], amountVnd: FIRST1 - 1000 }, { ...s.items[1], amountVnd: SECOND1 + 1000 }]),
      );
      const [raised] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [{ ...s.items[0], amountVnd: FIRST1 + 1000 }, { ...s.items[1], amountVnd: SECOND1 - 1000 }]),
      );
      // Pay 500 more; oldest first it goes to instalment 1 (now FIRST1 + 1000): paid = FIRST1 + 500.
      // It may drop to exactly what was paid, not below.
      await rows(tx, record(PAY1.enrolmentId, 500));
      const below = await fails(
        tx,
        replace(PAY1.enrolmentId, raised.schedule_stamp, [{ ...s.items[0], amountVnd: FIRST1 + 499 }, { ...s.items[1], amountVnd: SECOND1 - 499 }]),
      );
      const [exact] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, raised.schedule_stamp, [{ ...s.items[0], amountVnd: FIRST1 + 500 }, { ...s.items[1], amountVnd: SECOND1 - 500 }]),
      );
      // Void every payment of the enrolment: instalment 1 may now be removed.
      for (const p of await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId} and voided_at is null`)) {
        await rows(tx, sql`select * from app_void_payment(${p.id}::uuid, 'Nhập sai')`);
      }
      const [gone] = await rows<Replaced>(tx, replace(PAY1.enrolmentId, exact.schedule_stamp, [{ ...s.items[1], id: s.rows[1].id, amountVnd: PRICE1 }]));
      return { removed, lowered, raised, below, exact, gone };
    });
    expect(r.removed).toMatchObject({ code: "23514", constraint: "payment_schedule_paid_removed" });
    expect(r.lowered).toMatchObject({ code: "23514", constraint: "payment_schedule_below_paid", detail: `paid_vnd=${FIRST1}` });
    expect(r.raised).toMatchObject({ changed: 2 });
    expect(r.below).toMatchObject({ code: "23514", constraint: "payment_schedule_below_paid", detail: `paid_vnd=${FIRST1 + 500}` });
    expect(r.exact).toMatchObject({ changed: 2 });
    expect(r.gone).toMatchObject({ removed: 1, changed: 1, instalment_count: 1 });
  });

  it("payments go to the oldest instalment first, never above its amount (allocation, 0038)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      await rows(tx, record(PAY1.enrolmentId, 1000));
      const earlier = new Date(`${s.items[0].dueDate}T00:00:00Z`);
      earlier.setUTCDate(earlier.getUTCDate() - 1);
      const [moved] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [{ ...s.items[0], dueDate: earlier.toISOString().slice(0, 10) }, s.items[1]]),
      );
      const sched = await getPaymentSchedule(tx, PAY1.enrolmentId);
      return { moved, sched };
    });
    expect(r.moved).toMatchObject({ changed: 1 });
    expect(r.sched?.instalments.map((i) => [i.amountVnd, i.paidVnd, i.paid])).toEqual([
      [FIRST1, FIRST1, "paid"],
      [SECOND1, 1000, "partly_paid"],
    ]);
    expect(r.sched).toMatchObject({ paidVnd: FIRST1 + 1000, balanceVnd: PRICE1 - FIRST1 - 1000, tuitionStatus: "partly_paid" });
  });

  it("a later instalment with payments cannot be removed either; a void gives the latest money back first", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      const [p] = await rows<{ payment_id: string }>(tx, record(PAY1.enrolmentId, 1000));
      // Instalment 2 now shows 1000 paid: it may not be removed nor set below 1000.
      const removed2 = await fails(tx, replace(PAY1.enrolmentId, s.stamp, [{ ...s.items[0], amountVnd: FIRST1 }, { dueDate: s.items[1].dueDate, amountVnd: SECOND1 }]));
      const below2 = await fails(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [s.items[0], { ...s.items[1], amountVnd: 999 }, { dueDate: s.items[1].dueDate, amountVnd: SECOND1 - 999 }]),
      );
      await rows(tx, sql`select * from app_void_payment(${p.payment_id}::uuid, 'Nhập sai')`);
      const after = (await getPaymentSchedule(tx, PAY1.enrolmentId))!.instalments.map((i) => i.paidVnd);
      return { removed2, below2, after };
    });
    expect(r.removed2).toMatchObject({ code: "23514", constraint: "payment_schedule_paid_removed" });
    expect(r.below2).toMatchObject({ code: "23514", constraint: "payment_schedule_below_paid", detail: "paid_vnd=1000" });
    expect(r.after).toEqual([FIRST1, 0]);
  });

  // Review B1 of #84: the check is on the allocation AFTER the save (the paid total spread oldest
  // first over the new list), not only on the amounts of the kept instalments.
  const dayBefore = (d: string) => {
    const x = new Date(`${d}T00:00:00Z`);
    x.setUTCDate(x.getUTCDate() - 1);
    return x.toISOString().slice(0, 10);
  };

  it("a new instalment before a paid one cannot take its money (below_paid); one after it may", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const s = await seeded(tx);
      // Instalment 1 is paid (FIRST1). A new earlier instalment would take the money first.
      const inserted = await fails(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [
          { dueDate: dayBefore(s.items[0].dueDate), amountVnd: 1000 },
          s.items[0],
          { ...s.items[1], amountVnd: SECOND1 - 1000 },
        ]),
      );
      // The reviewer's case: a new earlier instalment of FIRST1, instalment 1 kept (date kept),
      // the unpaid instalment 2 removed. Instalment 1 would show 0 paid.
      const sameAmount = await fails(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [
          { dueDate: dayBefore(s.items[0].dueDate), amountVnd: FIRST1 },
          { ...s.items[0], amountVnd: SECOND1 },
        ]),
      );
      const [after] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [s.items[0], { dueDate: s.items[1].dueDate, amountVnd: 1000 }, { ...s.items[1], amountVnd: SECOND1 - 1000 }]),
      );
      const paid = (await getPaymentSchedule(tx, PAY1.enrolmentId))!.instalments.map((i) => i.paidVnd);
      return { inserted, sameAmount, after, paid };
    });
    expect(r.inserted).toMatchObject({ code: "23514", constraint: "payment_schedule_below_paid", detail: `paid_vnd=${FIRST1}` });
    expect(r.sameAmount).toMatchObject({ code: "23514", constraint: "payment_schedule_below_paid", detail: `paid_vnd=${FIRST1}` });
    expect(r.after).toMatchObject({ added: 1, changed: 1 });
    expect(r.paid).toEqual([FIRST1, 0, 0]);
  });

  it("raising an earlier instalment cannot starve a partly paid later one (below_paid)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      await rows(tx, record(PAY1.enrolmentId, 1000));
      // Instalment 2 shows 1000 paid. Raising 1 by 500 would leave it 500.
      const raised = await fails(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [{ ...s.items[0], amountVnd: FIRST1 + 500 }, { ...s.items[1], amountVnd: SECOND1 - 500 }]),
      );
      // Moving instalment 1's date earlier changes nothing in the allocation: accepted.
      const [moved] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, s.stamp, [{ ...s.items[0], dueDate: dayBefore(s.items[0].dueDate) }, s.items[1]]),
      );
      return { raised, moved };
    });
    expect(r.raised).toMatchObject({ code: "23514", constraint: "payment_schedule_below_paid", detail: "paid_vnd=1000" });
    expect(r.moved).toMatchObject({ changed: 1 });
  });
});

describe("a changed agreed price (AC4)", () => {
  const newPrice = (tx: Tx, price: number) =>
    tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                   values (${A.id}, ${B1}, ${PAY1.enrolmentId}, 2, null, ${price})`);

  it("flags the schedule until it is adjusted; payments are still taken meanwhile (0038)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      const before = await getPaymentScheduleStatus(tx, [PAY1.enrolmentId]);
      await newPrice(tx, PRICE1 - 10_000);
      const flagged = await getPaymentScheduleStatus(tx, [PAY1.enrolmentId]);
      const whileMismatch = (await rows(tx, record(PAY1.enrolmentId, 1000, { allow: false }))).length;
      const oldSum = await fails(tx, replace(PAY1.enrolmentId, s.stamp, s.items));
      await rows(tx, replace(PAY1.enrolmentId, s.stamp, [s.items[0], { ...s.items[1], amountVnd: SECOND1 - 10_000 }]));
      const adjusted = await getPaymentScheduleStatus(tx, [PAY1.enrolmentId]);
      return { before, flagged, whileMismatch, oldSum, adjusted };
    });
    expect(r.before[0]).toMatchObject({ match: "matches", agreedPriceVnd: PRICE1, scheduledVnd: PRICE1, instalmentCount: 2 });
    expect(r.flagged[0]).toMatchObject({ match: "mismatch", agreedPriceVnd: PRICE1 - 10_000, scheduledVnd: PRICE1 });
    expect(r.whileMismatch).toBe(1);
    expect(r.oldSum).toMatchObject({ code: "23514", constraint: "payment_schedule_sum_mismatch" });
    expect(r.adjusted[0]).toMatchObject({ match: "matches", scheduledVnd: PRICE1 - 10_000 });
  });

  it("a fully paid enrolment whose price went down can be re-planned in any shape (payments cover it all)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await seeded(tx);
      await rows(tx, record(PAY1.enrolmentId, SECOND1, { allow: false })); // now paid = PRICE1
      await newPrice(tx, PRICE1 - 10_000);
      const [lowerSecond] = await rows<Replaced>(tx, replace(PAY1.enrolmentId, s.stamp, [s.items[0], { ...s.items[1], amountVnd: SECOND1 - 10_000 }]));
      const [single] = await rows<Replaced>(
        tx,
        replace(PAY1.enrolmentId, lowerSecond.schedule_stamp, [{ dueDate: s.items[0].dueDate, amountVnd: PRICE1 - 10_000 }]),
      );
      const sched = (await getPaymentSchedule(tx, PAY1.enrolmentId))!;
      return { lowerSecond, single, sched };
    });
    expect(r.lowerSecond).toMatchObject({ changed: 1 });
    expect(r.single).toMatchObject({ added: 1, removed: 2 });
    expect(r.sched.instalments.map((i) => [i.amountVnd, i.paidVnd, i.paid])).toEqual([[PRICE1 - 10_000, PRICE1 - 10_000, "paid"]]);
    expect(r.sched).toMatchObject({ paidVnd: PRICE1, balanceVnd: -10_000, tuitionStatus: "paid" });
  });

  it("an enrolment without instalments is 'none'", async () => {
    const r = await inRollback(ctx("owner"), (tx) => getPaymentScheduleStatus(tx, [FREE.id]));
    expect(r).toEqual([
      { enrolmentId: FREE.id, branchId: B1, agreedPriceVnd: FREE.agreedPriceVnd, scheduledVnd: 0, instalmentCount: 0, match: "none", stamp: EMPTY_STAMP },
    ]);
  });
});

describe("who may save and read schedules (AC6)", () => {
  it.each(["teacher", "hr"] as const)("%s is refused before the enrolment is looked up (42501) and reads nothing", async (role) => {
    const r = await inRollback(ctx(role), async (tx) => ({
      save: await fails(tx, replace(PAY1.enrolmentId, EMPTY_STAMP, [])),
      status: await getPaymentScheduleStatus(tx, [PAY1.enrolmentId, PAY2.enrolmentId]),
      sched: await getPaymentSchedule(tx, PAY1.enrolmentId),
    }));
    expect(r.save).toMatchObject({ code: "42501", constraint: "payment_schedule_role" });
    expect(r.status).toEqual([]);
    expect(r.sched).toBeNull();
  });

  it("anonymous and system contexts are refused", async () => {
    const anon = await inRollback(anonymousContext(A.id), (tx) => fails(tx, replace(PAY1.enrolmentId, EMPTY_STAMP, [])));
    let sys: PgFailure | undefined;
    await withSystemActor(
      A.id,
      async (tx) => {
        sys = await fails(tx, replace(PAY1.enrolmentId, EMPTY_STAMP, []));
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    expect(anon).toMatchObject({ code: "42501", constraint: "payment_schedule_role" });
    expect(sys).toMatchObject({ code: "42501", constraint: "payment_schedule_role" });
  });

  it("an enrolment in another branch or tenant is not found (23503), and not readable", async () => {
    const r = await inRollback(ctx("sales", [B2]), async (tx) => ({
      otherBranch: await fails(tx, replace(PAY1.enrolmentId, EMPTY_STAMP, [])),
      otherTenant: await fails(tx, replace(B.records.payments[0].enrolmentId, EMPTY_STAMP, [])),
      status: await getPaymentScheduleStatus(tx, [PAY1.enrolmentId, PAY2.enrolmentId]),
      sched: await getPaymentSchedule(tx, PAY1.enrolmentId),
    }));
    expect(r.otherBranch).toMatchObject({ code: "23503", constraint: "payment_schedule_enrolment_fk" });
    expect(r.otherTenant).toMatchObject({ code: "23503", constraint: "payment_schedule_enrolment_fk" });
    expect(r.status.map((x) => x.enrolmentId)).toEqual([PAY2.enrolmentId]);
    expect(r.sched).toBeNull();
  });

  it("payments.schedule_roles narrows who saves; a role outside the tuition family raises 22023", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.schedule_roles", ["owner"]);
      await tx.execute(sql`select set_config('app.role', 'sales', true), set_config('app.user_id', ${userId("sales")}, true)`);
      const sales = await fails(tx, replace(PAY1.enrolmentId, EMPTY_STAMP, []));
      await tx.execute(sql`select set_config('app.role', 'owner', true), set_config('app.user_id', ${userId("owner")}, true)`);
      await setSetting(tx, "payments.schedule_roles", ["owner", "teacher"]);
      const malformed = await fails(tx, replace(PAY1.enrolmentId, EMPTY_STAMP, []));
      return { sales, malformed };
    });
    expect(r.sales).toMatchObject({ code: "42501", constraint: "payment_schedule_role" });
    expect(r.malformed.code).toBe("22023");
  });
});

describe("service wrappers (src/modules/records/payments.ts)", () => {
  it("getPaymentSchedule returns the instalments with what was paid; replacePaymentSchedule writes one audit entry", async () => {
    const r = await inRollback(ctx("branch_manager", [B1]), async (tx) => {
      const sched = (await getPaymentSchedule(tx, PAY1.enrolmentId))!;
      const unchanged = await replacePaymentSchedule(tx, {
        enrolmentId: PAY1.enrolmentId,
        expectedStamp: sched.stamp,
        instalments: sched.instalments.map((i) => ({ id: i.id, dueDate: i.dueDate, amountVnd: i.amountVnd })),
      });
      const saved = await replacePaymentSchedule(tx, {
        enrolmentId: PAY1.enrolmentId,
        expectedStamp: sched.stamp,
        instalments: [
          { id: sched.instalments[0].id, dueDate: sched.instalments[0].dueDate, amountVnd: FIRST1 },
          { dueDate: "2027-06-01", amountVnd: SECOND1 },
        ],
      });
      const audit = await rows<{ action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, entity_type, entity_id, branch_id, data from audit_log where action = 'payment_schedule.changed'`,
      );
      return { sched, unchanged, saved, audit };
    });
    expect(r.sched).toMatchObject({ match: "matches", instalmentCount: 2, agreedPriceVnd: PRICE1 });
    expect(r.sched.instalments.map((i) => [i.sequence, i.amountVnd, i.paidVnd, i.paid])).toEqual([
      [1, FIRST1, FIRST1, "paid"],
      [2, SECOND1, 0, "unpaid"],
    ]);
    expect(r.unchanged).toMatchObject({ added: 0, changed: 0, removed: 0, stamp: r.sched.stamp });
    expect(r.saved).toMatchObject({ added: 1, changed: 0, removed: 1, instalmentCount: 2, totalVnd: PRICE1, branchId: B1 });
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({ entity_type: "enrolment", entity_id: PAY1.enrolmentId, branch_id: B1 });
    expect(JSON.stringify(r.audit[0].data)).toContain(`"totalVnd":${PRICE1}`);
    expect(Object.keys((r.audit[0].data as { metadata?: object }).metadata ?? r.audit[0].data).sort()).toEqual(
      expect.arrayContaining(["added", "changed", "instalmentCount", "removed", "totalVnd"]),
    );
  });

  it("the audit entry is restricted: teacher and HR do not read it", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const sched = (await getPaymentSchedule(tx, PAY1.enrolmentId))!;
      await replacePaymentSchedule(tx, {
        enrolmentId: PAY1.enrolmentId,
        expectedStamp: sched.stamp,
        instalments: [
          { id: sched.instalments[0].id, dueDate: sched.instalments[0].dueDate, amountVnd: FIRST1 },
          { dueDate: "2027-06-01", amountVnd: SECOND1 },
        ],
      });
      const seen: Record<string, number> = {};
      for (const role of ["owner", "teacher", "hr"] as const) {
        await tx.execute(sql`select set_config('app.role', ${role}, true)`);
        seen[role] = (await rows(tx, sql`select 1 from audit_log where action = 'payment_schedule.changed'`)).length;
      }
      return seen;
    });
    expect(r).toEqual({ owner: 1, teacher: 0, hr: 0 });
  });

  it("replacePaymentSchedule refuses an amount that is not a safe integer before calling the database", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      try {
        await replacePaymentSchedule(tx, { enrolmentId: PAY1.enrolmentId, expectedStamp: EMPTY_STAMP, instalments: [{ dueDate: "2027-01-01", amountVnd: 1.5 }] });
        return "ran";
      } catch (e) {
        return e instanceof RangeError ? "range" : String(e);
      }
    });
    expect(r).toBe("range");
  });
});

describe("concurrency (committed on an enrolment without a schedule, then removed)", () => {
  async function cleanup(): Promise<void> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      await s.begin(async (tx) => {
        await tx.unsafe(`ALTER TABLE commission_accrual_job NO FORCE ROW LEVEL SECURITY;
                         ALTER TABLE receipt NO FORCE ROW LEVEL SECURITY;
                         ALTER TABLE payment NO FORCE ROW LEVEL SECURITY;
                         ALTER TABLE receipt_counter NO FORCE ROW LEVEL SECURITY;
                         ALTER TABLE payment_schedule NO FORCE ROW LEVEL SECURITY;`);
        const ids = (await tx`select id from payment where enrolment_id = ${FREE.id}`).map((x) => x.id as string);
        if (ids.length > 0) {
          await tx`delete from commission_accrual_job where payment_id in ${tx(ids)}`;
          await tx`delete from receipt where payment_id in ${tx(ids)}`;
          await tx`delete from payment where id in ${tx(ids)}`;
          await tx`update receipt_counter set next_number = next_number - ${ids.length}
                   where tenant_id = ${A.id} and branch_id = ${B1} and year = ${centerYear()}`;
        }
        await tx`delete from payment_schedule where enrolment_id = ${FREE.id}`;
        await tx.unsafe(`ALTER TABLE commission_accrual_job FORCE ROW LEVEL SECURITY;
                         ALTER TABLE receipt FORCE ROW LEVEL SECURITY;
                         ALTER TABLE payment FORCE ROW LEVEL SECURITY;
                         ALTER TABLE receipt_counter FORCE ROW LEVEL SECURITY;
                         ALTER TABLE payment_schedule FORCE ROW LEVEL SECURITY;`);
      });
    } finally {
      await s.end({ timeout: 5 });
    }
  }

  /** Runs `first` in c1 and holds its transaction open until `second` (c2) has started waiting. */
  async function race<T1, T2>(first: (tx: Tx) => Promise<T1>, second: (tx: Tx) => Promise<T2>, commitFirst = true) {
    const c1 = createDb(process.env.DATABASE_URL!, { max: 1 });
    const c2 = createDb(process.env.DATABASE_URL!, { max: 1 });
    try {
      let release!: () => void;
      const gate = new Promise<void>((res) => (release = res));
      let started!: () => void;
      const ready = new Promise<void>((res) => (started = res));
      const t1 = withTenant(
        ctx("owner"),
        async (tx) => {
          const out = await first(tx);
          started();
          await gate;
          if (!commitFirst) throw new Rollback();
          return out;
        },
        c1.db,
      ).catch((e) => (e instanceof Rollback ? undefined : Promise.reject(e)));
      await ready;
      let done2 = false;
      const t2 = withTenant(ctx("sales", [B1]), (tx) => second(tx), c2.db).then(
        (ok) => ({ ok }),
        (e) => {
          const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? (e as { code?: string; constraint_name?: string });
          return { failed: { code: c.code, constraint: c.constraint_name } };
        },
      );
      void t2.finally(() => (done2 = true));
      await new Promise((r) => setTimeout(r, 300));
      const waited = !done2;
      release();
      const [r1, r2] = await Promise.all([t1, t2]);
      return { r1, r2, waited };
    } finally {
      await c1.close();
      await c2.close();
    }
  }

  it("two saves from the same stamp: the second waits, then is refused as stale", async () => {
    try {
      const full = [{ dueDate: FREE.startDate, amountVnd: FREE.agreedPriceVnd }];
      const halves = [
        { dueDate: FREE.startDate, amountVnd: 1000 },
        { dueDate: FREE.startDate, amountVnd: FREE.agreedPriceVnd - 1000 },
      ];
      const r = await race(
        (tx) => rows<Replaced>(tx, replace(FREE.id, EMPTY_STAMP, full)),
        (tx) => rows<Replaced>(tx, replace(FREE.id, EMPTY_STAMP, halves)),
      );
      expect(r.waited).toBe(true);
      expect(r.r2).toEqual({ failed: { code: "40001", constraint: "payment_schedule_stale" } });
    } finally {
      await cleanup();
    }
  });

  it("a payment waits for a schedule save of the same enrolment, then is recorded (enrolment lock, 0038)", async () => {
    try {
      const st = await withTenant(ctx("owner"), (tx) =>
        rows<Replaced>(tx, replace(FREE.id, EMPTY_STAMP, [{ dueDate: FREE.startDate, amountVnd: FREE.agreedPriceVnd }])), app.db);
      const r = await race(
        (tx) => rows<Replaced>(tx, replace(FREE.id, st[0].schedule_stamp, [{ dueDate: FREE.startDate, amountVnd: FREE.agreedPriceVnd }])),
        (tx) => rows<{ replayed: boolean }>(tx, record(FREE.id, 1000)),
      );
      expect(r.waited).toBe(true);
      expect(r.r2).toMatchObject({ ok: [{ replayed: false }] });
    } finally {
      await cleanup();
    }
  });

  it("a save removing an instalment waits for a payment, then is refused (paid_removed: the payment went to it)", async () => {
    try {
      const st = await withTenant(ctx("owner"), (tx) =>
        rows<Replaced>(tx, replace(FREE.id, EMPTY_STAMP, [{ dueDate: FREE.startDate, amountVnd: FREE.agreedPriceVnd }])), app.db);
      const r = await race(
        (tx) => rows(tx, record(FREE.id, 1000)),
        (tx) => rows<Replaced>(tx, replace(FREE.id, st[0].schedule_stamp, [{ dueDate: FREE.startDate, amountVnd: FREE.agreedPriceVnd }])),
      );
      expect(r.waited).toBe(true);
      expect(r.r2).toEqual({ failed: { code: "23514", constraint: "payment_schedule_paid_removed" } });
    } finally {
      await cleanup();
    }
  });

  it("two payments that together overpay: the second waits, then needs the confirmation (AC2 of #84)", async () => {
    try {
      const r = await race(
        (tx) => rows(tx, record(FREE.id, FREE.agreedPriceVnd, { allow: false })),
        (tx) => rows(tx, record(FREE.id, 1000, { allow: false })),
      );
      expect(r.waited).toBe(true);
      expect(r.r2).toEqual({ failed: { code: "23514", constraint: "payment_overpayment" } });
    } finally {
      await cleanup();
    }
  });
});

describe("rollback of 0036 (drizzle/down/0036_payment_schedule_edit.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0036_payment_schedule_edit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const downSql = readFileSync(path.join(DIR, "down", "0036_payment_schedule_edit.sql"), "utf8");
  // 0038 sits on top: rolled back first and re-applied last.
  const up38 = readFileSync(path.join(DIR, "0038_payment_record.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const down38 = readFileSync(path.join(DIR, "down", "0038_payment_record.sql"), "utf8");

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

  const state = async (tx: postgres.TransactionSql) => ({
    fns: (await tx`select count(*)::int as n from pg_proc where proname in
                   ('app_replace_payment_schedule', 'app_payment_schedule_status', 'app_payment_schedule_stamp')`)[0].n as number,
    appInsert: (await tx`select has_table_privilege('iem_app', 'payment_schedule', 'INSERT') as b`)[0].b as boolean,
    action: ((await tx`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'audit_log_action_check'`)[0].d as string).includes(
      "payment_schedule.changed",
    ),
    category: (await tx`select app_audit_action_category('payment_schedule.changed') as c`)[0].c as string | null,
    mismatchCheck: ((await tx`select prosrc from pg_proc where proname = 'app_record_payment'`)[0].prosrc as string).includes("payment_schedule_mismatch"),
    recordFns: (await tx`select count(*)::int as n from pg_proc where proname = 'app_record_payment'`)[0].n as number,
  });

  it("runs down (0032 behaviour back) and up again", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [down38, downSql]);
      await tx.unsafe(down38);
      const before = await state(tx);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      const up = await state(tx);
      await tx.unsafe(up38);
      return { before, down, up };
    });
    if (r instanceof Error) throw r;
    const on = { fns: 3, appInsert: false, action: true, category: "tuition", mismatchCheck: true, recordFns: 1 };
    expect(r).toEqual({ before: on, down: { fns: 0, appInsert: true, action: false, category: null, mismatchCheck: false, recordFns: 1 }, up: on });
  });

  it("refuses while payment_schedule.changed audit entries exist", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id)
               values (${A.id}, 'user', ${userId("owner")}, 'payment_schedule.changed', 'enrolment', ${PAY1.enrolmentId})`;
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/payment_schedule.changed entries/);
  });
});
