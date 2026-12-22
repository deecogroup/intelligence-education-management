// Manual discounts (issue #147, drizzle/0151_manual_discounts.sql; defaults rows 21, 36, 65 and
// 360-364): who proposes (tenant setting, sales only on their own enrolments, HR and teachers never),
// who reads requests and the "price pending" flag, the owner's in-app notification, deciding through
// app_discount_request_decide (approve writes the next price revision with the previous lines copied
// and a manual line; decline needs a note), branch managers within discounts.manager_approve_max_vnd,
// the guards that keep every other way of writing a later price closed, uses not counted twice, the
// audit family, and the rollback with its chain.
// Rolled-back transactions on the seeded database as the APP role; enrolments, promotions and
// vouchers are made inside them (generated, obviously fake).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { CLEAR_0149, DOWN_0149, REAPPLY_0149, ROLLBACK_0149, UP_0149 } from "./rollback-0149";
import { CLEAR_0151, DOWN_0151, REAPPLY_0151, ROLLBACK_0151, UP_0151 } from "./rollback-0151";
import { REAPPLY_0152, ROLLBACK_0152 } from "./rollback-0152";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const userId = (role: StaffRole) => staff(role).userId!;
// Sessions course offered at both branches (seed fee at each). The branch manager holds B1, sales B2.
const COURSE = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;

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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

/** A new manual enrolment at the branch with its revision-1 price (list = the course fee), as the current caller. */
async function enrol(tx: Tx, branchId: string, o: { agreed?: number; salesperson?: string | null; price?: boolean } = {}): Promise<string> {
  const sid = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${sid}, ${A.id}, ${branchId}, ${"MD-" + sid.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status, salesperson_user_id)
        values (${A.id}, ${branchId}, ${sid}, ${COURSE.id}, '2027-03-01', 24, 'active', ${o.salesperson ?? null}) returning id`,
  );
  if (o.price !== false)
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                         values (${A.id}, ${branchId}, ${e.id}, 1, ${FEE}, ${o.agreed ?? FEE})`);
  return e.id;
}
async function promotion(tx: Tx, amount: number): Promise<string> {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, kind, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
        values (${A.id}, 'Ưu đãi mẫu (FAKE)', 'standard', 'amount', ${amount}, '2026-01-01', false, 'active', true) returning id`,
  );
  for (const b of [B1, B2]) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${b})`);
  return p.id;
}
const propose = (branchId: string, enrolmentId: string, amount: number) =>
  sql`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
      values (${A.id}, ${branchId}, ${enrolmentId}, ${amount}, '  Gia đình mẫu khó khăn (FAKE)  ')`;
async function proposed(tx: Tx, branchId: string, enrolmentId: string, amount: number): Promise<string> {
  const [r] = await rows<{ id: string }>(tx, sql`${propose(branchId, enrolmentId, amount)} returning id`);
  return r.id;
}
type Decided = {
  request_id: string;
  status: string;
  decided_amount_vnd: number | null;
  price_revision: number | null;
  previous_agreed_price_vnd: number | null;
  agreed_price_vnd: number | null;
  version: number;
};
const decideSql = (id: string, version: number, decision: string, amount: number | null = null, note: string | null = null) =>
  sql`select request_id, status, decided_amount_vnd::int, price_revision::int, previous_agreed_price_vnd::int,
             agreed_price_vnd::int, version from app_discount_request_decide(${id}::uuid, ${version}::int, ${decision}::text, ${amount}::bigint, ${note}::text)`;
const decide = async (tx: Tx, id: string, version: number, decision: string, amount: number | null = null, note: string | null = null) =>
  (await rows<Decided>(tx, decideSql(id, version, decision, amount, note)))[0];
const prices = (tx: Tx, e: string) =>
  rows<{ revision: number; list: number; agreed: number }>(
    tx,
    sql`select revision::int, list_price_vnd::int as list, agreed_price_vnd::int as agreed from enrolment_price where enrolment_id = ${e} order by revision`,
  );
const lines = (tx: Tx, e: string) =>
  rows<{ rev: number; promo: boolean; voucher: boolean; request: string | null; origin: number | null; amount: number; created_at: string }>(
    tx,
    sql`select price_revision::int as rev, promotion_id is not null as promo, voucher_id is not null as voucher,
               discount_request_id::text as request, origin_revision::int as origin, amount_vnd::int as amount, created_at::text
          from enrolment_discount where enrolment_id = ${e} order by price_revision, origin_revision nulls last, id`,
  );
const notices = (tx: Tx, entityId: string) =>
  rows<{ kind: string }>(tx, sql`select kind from notification where entity_type = 'discount_request' and entity_id = ${entityId}`);

/** As the owner ROLE (table owner) in a rolled-back transaction: for setup the app cannot do (backdating a line). */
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
const asOwnerUser = (tx: postgres.TransactionSql) => tx`
  select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
         set_config('app.user_id', ${staff("owner").userId}, true), set_config('app.role', 'owner', true),
         set_config('app.branch_ids', ${A.branches.map((b) => b.id).join(",")}, true)`;

describe("proposing a manual discount (#147 AC1, AC4, AC6)", () => {
  it("a branch manager proposes: pending, stamped by the database, and the owner gets an in-app notification", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, B1, e, 300_000);
      const [row] = await rows<Record<string, unknown>>(
        tx,
        sql`select status, proposed_by::text, reason, decided_by, price_revision, version from discount_request where id = ${id}`,
      );
      const mine = await notices(tx, id);
      await setRequestContext(tx, staff("owner"));
      const owners = await notices(tx, id);
      return { row, mine, owners };
    });
    expect(r.row).toEqual({
      status: "pending",
      proposed_by: userId("branch_manager"),
      reason: "Gia đình mẫu khó khăn (FAKE)",
      decided_by: null,
      price_revision: null,
      version: 1,
    });
    expect(r.mine).toEqual([]);
    expect(r.owners).toEqual([{ kind: "discount_request.proposed" }]);
  });

  it("sales, the accountant, HR and teachers cannot propose by default (setting discounts.request_roles)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B2, { salesperson: userId("sales") });
      const out: Record<string, PgFailure> = {};
      await setRequestContext(tx, staff("sales"));
      out.sales = await fails(tx, propose(B2, e2, 100_000));
      await setRequestContext(tx, staff("accountant"));
      out.accountant = await fails(tx, propose(B1, e1, 100_000));
      await setRequestContext(tx, staff("hr"));
      out.hr = await fails(tx, propose(B1, e1, 100_000));
      await setRequestContext(tx, staff("teacher"));
      out.teacher = await fails(tx, propose(B1, e1, 100_000));
      await setRequestContext(tx, staff("branch_manager"));
      out.otherBranch = await fails(tx, propose(B2, e2, 100_000));
      return out;
    });
    expect(r.sales).toMatchObject({ code: "42501", constraint: "discount_request_propose_role" });
    expect(r.accountant).toMatchObject({ code: "42501", constraint: "discount_request_propose_role" });
    expect(r.hr.code).toBe("42501");
    expect(r.teacher.code).toBe("42501");
    expect(r.otherBranch.code).toBe("42501");
  });

  it("when the center lets sales propose, they propose only on the enrolments credited to them", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.request_roles", ["owner", "branch_manager", "sales"]);
      const own = await enrol(tx, B2, { salesperson: userId("sales") });
      const other = await enrol(tx, B2);
      await setRequestContext(tx, staff("sales"));
      const id = await proposed(tx, B2, own, 100_000);
      const refused = await fails(tx, propose(B2, other, 100_000));
      return { id, refused };
    });
    expect(r.id).toBeTruthy();
    expect(r.refused).toMatchObject({ code: "42501", constraint: "discount_request_propose_role" });
  });

  it("needs a current price with a list price, at most the agreed price; one pending request per enrolment; never on an ended enrolment", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const unpriced = await enrol(tx, B1, { price: false });
      const e = await enrol(tx, B1, { agreed: FEE - 200_000 });
      const ended = await enrol(tx, B1);
      await tx.execute(sql`update enrolment set status = 'finished', end_date = '2027-06-01' where id = ${ended}`);
      await setRequestContext(tx, staff("branch_manager"));
      const out: Record<string, PgFailure> = {};
      out.noPrice = await fails(tx, propose(B1, unpriced, 100_000));
      out.tooMuch = await fails(tx, propose(B1, e, FEE - 200_000 + 1));
      out.ended = await fails(tx, propose(B1, ended, 100_000));
      await tx.execute(propose(B1, e, FEE - 200_000));
      out.second = await fails(tx, propose(B1, e, 1_000));
      return out;
    });
    expect(r.noPrice).toMatchObject({ code: "23514", constraint: "discount_request_no_price" });
    expect(r.tooMuch).toMatchObject({ code: "23514", constraint: "discount_request_exceeds_price" });
    expect(r.ended).toMatchObject({ code: "23514", constraint: "discount_request_enrolment_not_active" });
    expect(r.second).toMatchObject({ code: "23505", constraint: "discount_request_tenant_enrolment_pending_key" });
  });
});

describe("who reads requests and the price-pending flag (#147 AC3, AC4, AC6)", () => {
  it("owner, branch manager and accountant of the branch read requests; sales only on their own enrolments; HR and teachers nothing", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.request_roles", ["owner", "branch_manager", "sales"]);
      const own = await enrol(tx, B2, { salesperson: userId("sales") });
      const other = await enrol(tx, B2);
      const atB1 = await enrol(tx, B1);
      const ids = [await proposed(tx, B2, own, 100_000), await proposed(tx, B2, other, 100_000), await proposed(tx, B1, atB1, 100_000)];
      const seen: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
        await setRequestContext(tx, staff(role));
        const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from discount_request where id in (${ids[0]}, ${ids[1]}, ${ids[2]})`);
        seen[role] = n.n;
      }
      await setRequestContext(tx, staff("sales"));
      const [salesOwn] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from discount_request where id = ${ids[0]}`);
      return { seen, salesOwn: salesOwn.n };
    });
    expect(r.seen).toEqual({ owner: 3, branch_manager: 1, accountant: 3, sales: 1, hr: 0, teacher: 0 });
    expect(r.salesOwn).toBe(1);
  });

  it("app_enrolment_discount_pending flags pending enrolments for every tuition reader of the branch (sales included), never HR or teachers", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const pending = await enrol(tx, B2);
      const none = await enrol(tx, B2);
      await proposed(tx, B2, pending, 100_000);
      const call = sql`select enrolment_id::text from app_enrolment_discount_pending(array[${pending}::uuid, ${none}::uuid])`;
      const out: Record<string, unknown> = {};
      for (const role of ["owner", "accountant", "sales", "hr", "teacher", "branch_manager"] as const) {
        await setRequestContext(tx, staff(role));
        out[role] = (await rows<{ enrolment_id: string }>(tx, call)).map((x) => x.enrolment_id);
      }
      await setRequestContext(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      out.system = await fails(tx, call);
      return { out, pending };
    });
    expect(r.out.owner).toEqual([r.pending]);
    expect(r.out.accountant).toEqual([r.pending]);
    expect(r.out.sales).toEqual([r.pending]);
    expect(r.out.hr).toEqual([]);
    expect(r.out.teacher).toEqual([]);
    expect(r.out.branch_manager).toEqual([]); // B2 is not theirs
    expect(r.out.system).toMatchObject({ code: "42501", constraint: "discount_request_pending_actor" });
  });
});

describe("deciding (#147 AC2, AC5)", () => {
  it("approve: the next revision keeps the list price, takes the amount off the agreed price, copies the earlier lines without counting their uses, adds the manual line; the proposer is notified", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const p = await promotion(tx, 200_000);
      const [v] = await rows<{ id: string }>(
        tx,
        sql`insert into voucher (tenant_id, branch_id, code, discount_type, amount_vnd, expires_on, usage_limit)
            values (${A.id}, ${B1}, ${"MD-" + randomUUID().slice(0, 8).toUpperCase()}, 'amount', 100000, '2099-12-31', 5) returning id`,
      );
      const e = await enrol(tx, B1, { agreed: FEE - 200_000 });
      await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd)
                           values (${A.id}, ${B1}, ${e}, 1, ${p}, 200000)`);
      // The promotion is not combinable: a voucher line after it is refused, so the voucher goes on another enrolment.
      const e2 = await enrol(tx, B1, { agreed: FEE - 100_000 });
      await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, voucher_id, amount_vnd)
                           values (${A.id}, ${B1}, ${e2}, 1, ${v.id}, 100000)`);
      const before = await rows<{ t: number; u: number }>(
        tx,
        sql`select (select times_used from promotion where id = ${p})::int as t, (select used_count from voucher where id = ${v.id})::int as u`,
      );
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, B1, e, 500_000);
      const id2 = await proposed(tx, B1, e2, 50_000);
      await setRequestContext(tx, staff("owner"));
      const decided = await decide(tx, id, 1, "approved", 400_000, "Đồng ý một phần");
      const decided2 = await decide(tx, id2, 1, "approved");
      const after = await rows<{ t: number; u: number }>(
        tx,
        sql`select (select times_used from promotion where id = ${p})::int as t, (select used_count from voucher where id = ${v.id})::int as u`,
      );
      const out = { decided, decided2, prices: await prices(tx, e), lines: await lines(tx, e), lines2: await lines(tx, e2), before, after };
      await setRequestContext(tx, staff("branch_manager"));
      return { ...out, id, notified: await notices(tx, id) };
    });
    expect(r.decided).toMatchObject({ status: "approved", decided_amount_vnd: 400_000, price_revision: 2, previous_agreed_price_vnd: FEE - 200_000, agreed_price_vnd: FEE - 600_000, version: 2 });
    expect(r.decided2).toMatchObject({ status: "approved", decided_amount_vnd: 50_000, price_revision: 2, agreed_price_vnd: FEE - 150_000 });
    expect(r.prices).toEqual([
      { revision: 1, list: FEE, agreed: FEE - 200_000 },
      { revision: 2, list: FEE, agreed: FEE - 600_000 },
    ]);
    expect(r.lines.map((l) => ({ rev: l.rev, promo: l.promo, voucher: l.voucher, request: l.request, origin: l.origin, amount: l.amount }))).toEqual([
      { rev: 1, promo: true, voucher: false, request: null, origin: null, amount: 200_000 },
      { rev: 2, promo: true, voucher: false, request: null, origin: 1, amount: 200_000 },
      { rev: 2, promo: false, voucher: false, request: r.id, origin: null, amount: 400_000 },
    ]);
    expect(r.lines2.filter((l) => l.rev === 2).map((l) => [l.voucher, l.origin])).toEqual([
      [true, 1],
      [false, null],
    ]);
    expect(r.after).toEqual(r.before);
    expect(r.notified).toEqual([{ kind: "discount_request.approved" }]);
  });

  it("a copied line keeps the original line's time, so reports count it in the month it was given (row 282)", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await asOwnerUser(tx);
      const [p] = await tx<{ id: string }[]>`
        insert into promotion (tenant_id, name, kind, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
        values (${A.id}, 'Ưu đãi mẫu (FAKE)', 'standard', 'amount', 100000, '2026-01-01', true, 'active', true) returning id`;
      await tx`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B1})`;
      const [s] = await tx<{ id: string }[]>`
        insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
        values (${A.id}, ${B1}, ${"MD-" + randomUUID().slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', '2017-01-01') returning id`;
      const [e] = await tx<{ id: string }[]>`
        insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
        values (${A.id}, ${B1}, ${s.id}, ${COURSE.id}, '2027-03-01', 24, 'active') returning id`;
      await tx`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
               values (${A.id}, ${B1}, ${e.id}, 1, ${FEE}, ${FEE - 100_000})`;
      await tx`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd)
               values (${A.id}, ${B1}, ${e.id}, 1, ${p.id}, 100000)`;
      // Backdate the original line (as if given in an earlier month); the table owner bypasses row security once lifted.
      await tx`set constraints all immediate`;
      await tx`alter table enrolment_discount no force row level security`;
      await tx`update enrolment_discount set created_at = '2026-01-15T03:00:00Z' where enrolment_id = ${e.id}`;
      await tx`alter table enrolment_discount force row level security`;
      const [r] = await tx<{ id: string }[]>`
        insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
        values (${A.id}, ${B1}, ${e.id}, 50000, 'Lý do mẫu (FAKE)') returning id`;
      await tx`select * from app_discount_request_decide(${r.id}::uuid, 1, 'approved', null, null)`;
      return tx<{ rev: number; origin: number | null; at: string; recent: boolean }[]>`
        select price_revision::int as rev, origin_revision::int as origin, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD') as at,
               created_at > now() - interval '1 day' as recent
          from enrolment_discount where enrolment_id = ${e.id} order by price_revision, origin_revision nulls last`;
    });
    if (out instanceof Error) throw out;
    expect(out.map((x) => ({ ...x }))).toEqual([
      { rev: 1, origin: null, at: "2026-01-15", recent: false },
      { rev: 2, origin: 1, at: "2026-01-15", recent: false },
      { rev: 2, origin: null, at: expect.any(String), recent: true },
    ]);
  });

  it("a second approval copies the first manual line; a price the owner typed without lines is the base", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      // The owner's own price (revision 2, no lines; defaults row 202).
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           values (${A.id}, ${B1}, ${e}, 2, ${FEE}, ${FEE - 1_000_000})`);
      await setRequestContext(tx, staff("branch_manager"));
      const first = await proposed(tx, B1, e, 100_000);
      await setRequestContext(tx, staff("owner"));
      await decide(tx, first, 1, "approved");
      await setRequestContext(tx, staff("branch_manager"));
      const second = await proposed(tx, B1, e, 200_000);
      await setRequestContext(tx, staff("owner"));
      const d = await decide(tx, second, 1, "approved");
      return { d, first, second, prices: await prices(tx, e), lines: (await lines(tx, e)).map((l) => ({ rev: l.rev, promo: l.promo, voucher: l.voucher, request: l.request, origin: l.origin, amount: l.amount })) };
    });
    expect(r.d).toMatchObject({ price_revision: 4, previous_agreed_price_vnd: FEE - 1_100_000, agreed_price_vnd: FEE - 1_300_000 });
    expect(r.prices.map((p) => p.agreed)).toEqual([FEE, FEE - 1_000_000, FEE - 1_100_000, FEE - 1_300_000]);
    expect(r.lines).toEqual([
      { rev: 3, promo: false, voucher: false, request: r.first, origin: null, amount: 100_000 },
      { rev: 4, promo: false, voucher: false, request: r.first, origin: 3, amount: 100_000 },
      { rev: 4, promo: false, voucher: false, request: r.second, origin: null, amount: 200_000 },
    ]);
  });

  it("decline needs a note, writes no price and notifies the proposer; the decision is final", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, B1, e, 100_000);
      await setRequestContext(tx, staff("owner"));
      const noNote = await fails(tx, decideSql(id, 1, "declined", null, "   "));
      const d = await decide(tx, id, 1, "declined", null, "Chưa đủ điều kiện");
      const again = await fails(tx, decideSql(id, 2, "approved"));
      const stale = await fails(tx, decideSql(id, 1, "approved"));
      const p = await prices(tx, e);
      await setRequestContext(tx, staff("branch_manager"));
      return { noNote, d, again, stale, p, notified: await notices(tx, id) };
    });
    expect(r.noNote).toMatchObject({ code: "23514", constraint: "discount_request_note_required" });
    expect(r.d).toMatchObject({ status: "declined", decided_amount_vnd: null, price_revision: null, agreed_price_vnd: null, version: 2 });
    expect(r.again).toMatchObject({ code: "23514", constraint: "discount_request_final" });
    expect(r.stale).toMatchObject({ code: "40001", constraint: "discount_request_stale" });
    expect(r.p).toHaveLength(1);
    expect(r.notified).toEqual([{ kind: "discount_request.declined" }]);
  });

  it("refuses more than requested, an ended enrolment, a bad decision, and a request the caller cannot see", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      const id = await proposed(tx, B1, e, 100_000);
      const out: Record<string, PgFailure> = {};
      out.more = await fails(tx, decideSql(id, 1, "approved", 100_001));
      out.bad = await fails(tx, decideSql(id, 1, "maybe"));
      out.missing = await fails(tx, decideSql(randomUUID(), 1, "approved"));
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${e}`);
      // 0158 (#489): ending the enrolment closed the waiting request (version 2), so it is final.
      out.ended = await fails(tx, decideSql(id, 2, "approved"));
      await setRequestContext(tx, staff("owner", B));
      out.otherCenter = await fails(tx, decideSql(id, 1, "declined", null, "x"));
      return out;
    });
    expect(r.more).toMatchObject({ code: "23514", constraint: "discount_request_decided_exceeds_requested" });
    expect(r.bad).toMatchObject({ code: "22023", constraint: "discount_request_input" });
    expect(r.missing).toMatchObject({ code: "P0002", constraint: "discount_request_not_found" });
    expect(r.ended).toMatchObject({ code: "23514", constraint: "discount_request_final" });
    expect(r.otherCenter).toMatchObject({ code: "P0002", constraint: "discount_request_not_found" });
  });

  it("only the owner decides by default; sales, accountant, HR and teachers never", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B2, { salesperson: userId("sales") });
      await setRequestContext(tx, staff("branch_manager"));
      const id1 = await proposed(tx, B1, e1, 100_000);
      await setRequestContext(tx, staff("owner"));
      const id2 = await proposed(tx, B2, e2, 100_000);
      const out: Record<string, PgFailure> = {};
      await setRequestContext(tx, staff("branch_manager"));
      out.manager = await fails(tx, decideSql(id1, 1, "approved"));
      out.managerBare = await fails(tx, sql`update discount_request set status = 'declined', decision_note = 'x' where id = ${id1}`);
      await setRequestContext(tx, staff("accountant"));
      out.accountant = await fails(tx, decideSql(id1, 1, "approved"));
      await setRequestContext(tx, staff("sales"));
      out.sales = await fails(tx, decideSql(id2, 1, "approved"));
      await setRequestContext(tx, staff("hr"));
      out.hr = await fails(tx, decideSql(id1, 1, "approved"));
      await setRequestContext(tx, staff("teacher"));
      out.teacher = await fails(tx, decideSql(id1, 1, "approved"));
      return out;
    });
    expect(r.manager).toMatchObject({ code: "42501", constraint: "discount_request_decide_role" });
    expect(r.managerBare).toMatchObject({ code: "42501", constraint: "discount_request_decide_role" });
    // FOR UPDATE under the update policy: the accountant and sales cannot lock the row (not found for
    // the accountant, who reads it; sales read their own enrolment's request but may not update it).
    for (const k of ["accountant", "sales", "hr", "teacher"] as const) expect(["42501", "P0002"]).toContain(r[k].code);
  });

  it("with discounts.manager_approve_max_vnd (and discounts.allow_self_approval for their own) a branch manager decides small requests at their branch and writes the price", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.manager_approve_max_vnd", 500_000);
      await setting(tx, "discounts.allow_self_approval", true);
      const e = await enrol(tx, B1);
      const big = await enrol(tx, B1);
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, B1, e, 500_000);
      const bigId = await proposed(tx, B1, big, 500_001);
      const d = await decide(tx, id, 1, "approved");
      const refused = await fails(tx, decideSql(bigId, 1, "approved"));
      await setRequestContext(tx, staff("owner"));
      return { d, refused, prices: await prices(tx, e), notified: await notices(tx, id) };
    });
    expect(r.d).toMatchObject({ status: "approved", price_revision: 2, agreed_price_vnd: FEE - 500_000 });
    expect(r.prices).toHaveLength(2);
    expect(r.refused).toMatchObject({ code: "42501", constraint: "discount_request_decide_role" });
    expect(r.notified).toEqual([{ kind: "discount_request.proposed" }]); // decided by the proposer: no decision notice
  });

  it("the proposer or the owner withdraws a pending request; others cannot", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, B1, e, 100_000);
      await setRequestContext(tx, staff("accountant"));
      const accountant = await rows(tx, sql`update discount_request set status = 'withdrawn' where id = ${id} returning id`);
      await setRequestContext(tx, staff("branch_manager"));
      const [w] = await rows<{ status: string; decided_by: string }>(
        tx,
        sql`update discount_request set status = 'withdrawn', version = version + 1 where id = ${id} returning status, decided_by::text`,
      );
      return { accountant, w };
    });
    expect(r.accountant).toEqual([]); // the update policy matches no row for the accountant
    expect(r.w).toEqual({ status: "withdrawn", decided_by: userId("branch_manager") });
  });
});

describe("no other way to write a manual discount or a later price (#147 AC5, defaults row 21)", () => {
  it("a branch manager cannot write a later revision directly, nor a typed price next to an approval", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.manager_approve_max_vnd", 500_000);
      await setting(tx, "discounts.allow_self_approval", true); // their own request (0158)
      const e = await enrol(tx, B1);
      const out: Record<string, PgFailure> = {};
      await setRequestContext(tx, staff("branch_manager"));
      out.direct = await fails(tx, sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                                       values (${A.id}, ${B1}, ${e}, 2, ${FEE}, ${FEE - 100_000})`);
      // Approved by hand (as the decide function does) but priced with a typed revision without its line.
      const id = await proposed(tx, B1, e, 100_000);
      await tx.execute(sql`update discount_request set status = 'approved' where id = ${id}`);
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           values (${A.id}, ${B1}, ${e}, 2, ${FEE}, 0)`);
      out.typed = await fails(tx, sql`set constraints enrolment_price_manual_discount immediate`);
      return out;
    });
    expect(r.direct.code).toBe("42501");
    expect(r.typed).toMatchObject({ code: "42501", constraint: "enrolment_price_manual_discount" });
  });

  it("an approval without its price cannot commit; the price revision is set by the decider to a revision holding the line", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      const id = await proposed(tx, B1, e, 100_000);
      // In one statement with the approval: refused (the line must exist first).
      const together = await fails(tx, sql`update discount_request set status = 'approved', price_revision = 1 where id = ${id}`);
      await tx.execute(sql`update discount_request set status = 'approved' where id = ${id}`);
      // A revision without this request's line.
      const noLine = await fails(tx, sql`update discount_request set price_revision = 1 where id = ${id}`);
      const unpriced = await fails(tx, sql`set constraints discount_request_priced immediate`);
      return { together, noLine, unpriced };
    });
    expect(r.together).toMatchObject({ code: "23514", constraint: "discount_request_final" });
    expect(r.noLine).toMatchObject({ code: "23514", constraint: "discount_request_price_revision" });
    expect(r.unpriced).toMatchObject({ code: "23514", constraint: "discount_request_priced" });
  });

  it("manual lines need an approved, unpriced request decided by the caller, for its amount; copied lines must match", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      const id = await proposed(tx, B1, e, 100_000);
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           values (${A.id}, ${B1}, ${e}, 2, ${FEE}, ${FEE - 100_000})`);
      const line = (amount: number, origin: number | null = null) =>
        sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, discount_request_id, origin_revision, amount_vnd)
            values (${A.id}, ${B1}, ${e}, 2, ${id}, ${origin}, ${amount})`;
      const out: Record<string, PgFailure> = {};
      out.pending = await fails(tx, line(100_000));
      await tx.execute(sql`update discount_request set status = 'approved' where id = ${id}`);
      out.amount = await fails(tx, line(90_000));
      out.copy = await fails(tx, line(100_000, 1));
      out.conditionCheck = await fails(tx, sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, discount_request_id, amount_vnd, pay_by)
                                               values (${A.id}, ${B1}, ${e}, 2, ${id}, 100000, '2027-01-01')`);
      out.origin = await fails(tx, line(100_000, 2));
      return out;
    });
    expect(r.pending).toMatchObject({ code: "23514", constraint: "enrolment_discount_request_not_approved" });
    expect(r.amount).toMatchObject({ code: "23514", constraint: "enrolment_discount_request_not_approved" });
    expect(r.copy).toMatchObject({ code: "23514", constraint: "enrolment_discount_copy_mismatch" });
    expect(r.conditionCheck).toMatchObject({ code: "23514", constraint: "enrolment_discount_request_condition_check" });
    expect(r.origin).toMatchObject({ code: "23514", constraint: "enrolment_discount_origin_revision_check" });
  });

  it("a revision with a manual line must take exactly that amount off the previous price", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx, B1);
      const id = await proposed(tx, B1, e, 100_000);
      await tx.execute(sql`update discount_request set status = 'approved' where id = ${id}`);
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           values (${A.id}, ${B1}, ${e}, 2, ${FEE}, ${FEE - 150_000})`);
      await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, discount_request_id, amount_vnd)
                           values (${A.id}, ${B1}, ${e}, 2, ${id}, 100000)`);
      await tx.execute(sql`update discount_request set price_revision = 2 where id = ${id}`);
      return fails(tx, sql`set constraints enrolment_discount_agreed_price immediate`);
    });
    expect(r).toMatchObject({ code: "23514", constraint: "enrolment_discount_manual_price" });
  });

  it("deleting an enrolment gives a copied promotion use back once, not twice", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const p = await promotion(tx, 200_000);
      const e = await enrol(tx, B1, { agreed: FEE - 200_000 });
      await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd)
                           values (${A.id}, ${B1}, ${e}, 1, ${p}, 200000)`);
      const id = await proposed(tx, B1, e, 100_000);
      await decide(tx, id, 1, "approved");
      const [before] = await rows<{ t: number }>(tx, sql`select times_used::int as t from promotion where id = ${p}`);
      await tx.execute(sql`delete from enrolment where id = ${e}`);
      const [after] = await rows<{ t: number }>(tx, sql`select times_used::int as t from promotion where id = ${p}`);
      return { before: before.t, after: after.t };
    });
    expect(r).toEqual({ before: 1, after: 0 });
  });
});

describe("audit family of the #147 actions", () => {
  it("discount_request.* entries are the discount family: owner, branch manager and accountant of the branch, not sales", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const [c] = await rows<{ c: string }>(tx, sql`select app_audit_action_category('discount_request.approved') as c`);
      const read: Record<string, boolean> = {};
      for (const role of ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
        await setRequestContext(tx, staff(role));
        const branch = role === "sales" ? B2 : B1;
        const [x] = await rows<{ ok: boolean }>(tx, sql`select app_can_read_audit_category('discount', ${branch}::uuid) as ok`);
        read[role] = x.ok;
      }
      return { c: c.c, read };
    });
    expect(r.c).toBe("discount");
    expect(r.read).toEqual({ owner: true, branch_manager: true, accountant: true, sales: false, hr: false, teacher: false });
  });
});

describe("rollback of 0151 (drizzle/down/0151_manual_discounts.sql)", () => {
  type State = { columns: number; decide: boolean; guard: boolean; category: string | null; action: boolean; kind: boolean };
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<State[]>`
        select (select count(*)::int from information_schema.columns
                 where table_name = 'enrolment_discount' and column_name in ('discount_request_id', 'origin_revision')) as columns,
               exists (select 1 from pg_proc where proname = 'app_discount_request_decide') as decide,
               (select prosrc like '%enrolment_discount_copy_mismatch%' from pg_proc where proname = 'enrolment_discount_guard') as guard,
               app_audit_action_category('discount_request.approved') as category,
               (select pg_get_constraintdef(oid) like '%''discount_request.approved''%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%''discount_request.proposed''%' from pg_constraint where conname = 'notification_kind_check') as kind`
    )[0];

  it("refuses while a manual discount line exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await asOwnerUser(tx);
      const [s] = await tx<{ id: string }[]>`
        insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
        values (${A.id}, ${B1}, ${"RB-" + randomUUID().slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', '2017-01-01') returning id`;
      const [e] = await tx<{ id: string }[]>`
        insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
        values (${A.id}, ${B1}, ${s.id}, ${COURSE.id}, '2027-03-01', 24, 'active') returning id`;
      await tx`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
               values (${A.id}, ${B1}, ${e.id}, 1, ${FEE}, ${FEE})`;
      const [r] = await tx<{ id: string }[]>`
        insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
        values (${A.id}, ${B1}, ${e.id}, 100000, 'Lý do mẫu (FAKE)') returning id`;
      await tx`select * from app_discount_request_decide(${r.id}::uuid, 1, 'approved', null, null)`;
      await tx.unsafe(DOWN_0151);
      return "ran";
    });
    expect((err as Error).message).toMatch(/manual or copied discount lines exist; .* before rolling back 0151/);
  });

  it("refuses while a discount_request.* audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'discount_request.proposed', 'discount_request', ${randomUUID()})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0151);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has discount_request entries/);
  });

  it("restores 0149's state and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0152 (data export, #181, idx 118) is newer: ROLLBACK_0151 rolls it back first, as db:rollback
      // would, and REAPPLY_0151 re-applies it last.
      await dropAuditRowsOutside(tx, [ROLLBACK_0151]);
      await tx.unsafe(ROLLBACK_0151);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0151);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ columns: 2, decide: true, guard: true, category: "discount", action: true, kind: true });
    expect(out.down).toEqual({ columns: 0, decide: false, guard: false, category: null, action: false, kind: false });
    expect(out.up).toEqual(out.before);
  });

  it("is chained after 0152 (newer): ROLLBACK_0149 runs it first and REAPPLY_0149 re-applies it last", async () => {
    expect(ROLLBACK_0151).toBe(`${ROLLBACK_0152}\n${CLEAR_0151}\n${DOWN_0151}`);
    expect(REAPPLY_0151).toBe(`${UP_0151}\n${REAPPLY_0152}`);
    expect(ROLLBACK_0149).toBe(`${ROLLBACK_0151}\n${CLEAR_0149}\n${DOWN_0149}`);
    expect(REAPPLY_0149).toBe(`${UP_0149}\n${REAPPLY_0151}`);
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [ROLLBACK_0149]);
      await tx.unsafe(ROLLBACK_0149);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0149);
      return { down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.down).toMatchObject({ columns: 0, decide: false, action: false });
    expect(out.up).toEqual({ columns: 2, decide: true, guard: true, category: "discount", action: true, kind: true });
  });
});
