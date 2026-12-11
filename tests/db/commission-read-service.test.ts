// Commission read side (issue #152): getCommissionSummary, listCommissionLines and listUnassignedPayments
// against the seeded database as the APP role. Every test runs in a transaction that is rolled back. The
// accrual itself (what a payment, void or refund earns) is in commission.test.ts; here: who may read what
// (403 for HR and teachers on all three, sales own only, branch managers and accountants their branches, the
// owner all, another center nothing), the month bounds in the center's time zone, that voids and refunds lower
// the total of their own month, that the unassigned list drops a voided payment, and the sales rule columns.
// The job runs as the system actor (app_commission_accrue_pending); the app role cannot run the job itself.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addMonths, monthOfDate } from "@/features/commission/form";
import { getCommissionSummary, listCommissionLines, listUnassignedPayments } from "@/features/commission/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

type Ctx = PermissionContext & { branchIds: string[] };
const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): Ctx => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = user("sales").id;
const OWNER_ID = user("owner").id;
const OWNER = ctx("owner");
const ZONE = "Asia/Ho_Chi_Minh";
const THIS = monthOfDate(todayIn(ZONE));
const PREV = addMonths(THIS, -1);
const NO_ACCESS = ["hr", "teacher"] as const;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const data = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};

/** As the owner: a new student with a manual enrolment at `branchId`, credited to `salesperson`, priced. */
async function newEnrolment(tx: Tx, branchId: string, salesperson: string | null, agreed = 20_000_000): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branchId}, ${`HH-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Đọc Hoa Hồng (Mẫu)') returning id`,
  );
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${s.id}, ${course.id}, '2026-01-05', ${course.sessionCount}, ${salesperson}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, ${agreed}
                         from enrolment x left join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                        where x.id = ${e.id}`);
  return e.id;
}
/**
 * As the owner: moves the enrolment's student to `toBranchId` the only way a student changes branch
 * (0067, #273): a branch transfer of the enrolment, nothing carried over.
 */
async function transferTo(tx: Tx, enrolmentId: string, toBranchId: string): Promise<void> {
  const course = A.records.courses.find((c) => c.branchIds.includes(toBranchId))!;
  await tx.execute(sql`select * from app_transfer_enrolment(${enrolmentId}::uuid, ${course.id}::uuid, ${toBranchId}::uuid, '2026-02-05'::date,
        '2026-02-05'::date, null::integer, null::bigint, null::uuid, 0::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)',
        ${crypto.randomUUID()}::uuid)`);
}
async function pay(tx: Tx, enrolmentId: string, amount: number, paidAt?: string): Promise<string> {
  const [p] = await rows<{ payment_id: string }>(
    tx,
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
          ${paidAt ?? new Date(Date.now() - 60_000).toISOString()}::timestamptz, 'Ghi bù (mẫu)'::text, true, ${crypto.randomUUID()}::uuid)`,
  );
  return p.payment_id;
}
/** Runs the accrual job as the system actor, then goes back to `back`. */
async function accrue(tx: Tx, back: RequestContext = OWNER): Promise<void> {
  await as(tx, SYSTEM);
  await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
  await as(tx, back);
}
async function refundNow(tx: Tx, enrolmentId: string, amount: number): Promise<void> {
  const [refund] = await rows<{ refund_id: string; status: string }>(
    tx,
    sql`select refund_id, status from app_request_refund(${enrolmentId}::uuid, ${amount}::bigint, 0::bigint, null::integer, false,
          (now() at time zone ${ZONE})::date, 'Hoàn một phần (mẫu)', 'cash', now(), ${crypto.randomUUID()}::uuid)`,
  );
  if (refund.status !== "approved") {
    await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.allow_self_approval', 'true'::jsonb)
                         on conflict (tenant_id, key) do update set value = excluded.value`);
    await tx.execute(sql`select * from app_decide_refund(${refund.refund_id}::uuid, true, 'cash', now(), null::text)`);
  }
}
async function setSetting(tx: Tx, key: string, value: unknown, back: RequestContext) {
  await as(tx, OWNER);
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
  await as(tx, back);
}
const summary = async (tx: Tx, c: Ctx, input: Record<string, unknown> = {}) => data(await getCommissionSummary({ tx }, c, input));
const lines = async (tx: Tx, c: Ctx, input: Record<string, unknown> = {}) => data(await listCommissionLines({ tx }, c, input)).lines;
const unassigned = async (tx: Tx, c: Ctx, input: Record<string, unknown> = {}) => data(await listUnassignedPayments({ tx }, c, input)).payments;

describe("who reads what (AC5, defaults rows 34 and 168)", () => {
  it("sales read their own lines only; asking for someone else's, or the team through another id, is a 403 with reason own", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const mine = await newEnrolment(tx, B2, SALES);
      const theirs = await newEnrolment(tx, B2, OWNER_ID);
      await pay(tx, mine, 1_000_000);
      await pay(tx, theirs, 2_000_000);
      await accrue(tx);
      const owner = { summary: await summary(tx, OWNER, { month: THIS }), lines: await lines(tx, OWNER, { month: THIS }) };
      const salesCtx = ctx("sales");
      await as(tx, salesCtx);
      return {
        owner,
        summary: await summary(tx, salesCtx, { month: THIS }),
        lines: await lines(tx, salesCtx, { month: THIS }),
        sameId: await lines(tx, salesCtx, { month: THIS, salesUserId: SALES.toUpperCase() }),
        other: await refused(() => listCommissionLines({ tx }, salesCtx, { month: THIS, salesUserId: OWNER_ID })),
        otherBranch: await refused(() => getCommissionSummary({ tx }, salesCtx, { month: THIS, branchId: B1 })),
      };
    });
    expect(new Set(r.owner.summary.rows.map((x) => x.salesUserId))).toEqual(new Set([SALES, OWNER_ID]));
    expect(r.owner.lines.length).toBeGreaterThan(r.lines.length);
    expect(r.summary.rows.length).toBeGreaterThan(0);
    for (const row of r.summary.rows) expect(row).toMatchObject({ salesUserId: SALES, branchId: B2 });
    expect(r.summary.totals.amountVnd).toBe(r.owner.summary.rows.filter((x) => x.salesUserId === SALES && x.branchId === B2).reduce((n, x) => n + x.amountVnd, 0));
    expect(r.lines.length).toBeGreaterThan(0);
    expect(r.sameId).toEqual(r.lines);
    expect(r.other).toBeInstanceOf(ForbiddenError);
    expect(r.other).toMatchObject({ permission: "commission.read", reason: "own" });
    expect(r.otherBranch).toBeInstanceOf(ForbiddenError);
    expect(r.otherBranch).toMatchObject({ reason: "branch" });
  });

  it("a branch manager reads their branch only; an unknown id or a non-salesperson is refused as an invalid id", async () => {
    const bm = ctx("branch_manager");
    expect(bm.branchIds).toEqual([B1]);
    const r = await inRollback(OWNER, async (tx) => {
      const e1 = await newEnrolment(tx, B1, SALES);
      const e2 = await newEnrolment(tx, B2, SALES);
      await pay(tx, e1, 1_000_000);
      await pay(tx, e2, 1_000_000);
      await accrue(tx);
      const owner = await lines(tx, OWNER, { month: THIS });
      const ownerForSales = await lines(tx, OWNER, { month: THIS, salesUserId: SALES });
      await as(tx, bm);
      const s = await summary(tx, bm, { month: THIS });
      const l = await lines(tx, bm, { month: THIS });
      return {
        owner,
        s,
        l,
        ownerForSales,
        notMyBranch: await refused(() => getCommissionSummary({ tx }, bm, { month: THIS, branchId: B2 })),
        notMyLines: await refused(() => listCommissionLines({ tx }, bm, { month: THIS, branchId: B2 })),
        unknownId: await listCommissionLines({ tx }, bm, { month: THIS, salesUserId: crypto.randomUUID() }),
        notASalesperson: await listCommissionLines({ tx }, bm, { month: THIS, salesUserId: OWNER_ID }),
      };
    });
    expect(r.owner.some((x) => x.branchId === B2)).toBe(true);
    expect(r.s.rows.length).toBeGreaterThan(0);
    for (const row of r.s.rows) expect(row.branchId).toBe(B1);
    expect(r.l.length).toBeGreaterThan(0);
    for (const l of r.l) expect(l.branchId).toBe(B1);
    expect(r.ownerForSales.length).toBeGreaterThan(0);
    expect(r.notMyBranch).toBeInstanceOf(ForbiddenError);
    expect(r.notMyLines).toBeInstanceOf(ForbiddenError);
    for (const bad of [r.unknownId, r.notASalesperson]) expect(bad).toMatchObject({ ok: false, error: { code: "commission.sales_user_invalid" } });
  });

  for (const role of ["branch_manager", "accountant"] as const) {
    it(`${role}: a salesperson listed in the team table can be drilled into even without a user_branch at the viewer's branch`, async () => {
      const viewer = ctx(role, [B1]);
      const r = await inRollback(OWNER, async (tx) => {
        const [wb] = await rows<{ n: string }>(tx, sql`select count(*) as n from user_branch where tenant_id = ${A.id} and user_id = ${SALES} and branch_id = ${B1}`);
        await pay(tx, await newEnrolment(tx, B1, SALES), 1_000_000);
        await accrue(tx);
        await as(tx, viewer);
        const team = await summary(tx, viewer, { month: THIS });
        return { worksAtB1: Number(wb.n), team, drill: await listCommissionLines({ tx }, viewer, { month: THIS, salesUserId: SALES }) };
      });
      expect(r.worksAtB1).toBe(0); // precondition: the seed salesperson has no user_branch at branch 1
      expect(r.team.rows.some((x) => x.salesUserId === SALES && x.branchId === B1)).toBe(true);
      expect(r.drill).toMatchObject({ ok: true });
    });
  }

  it("an accountant reads the branches they are assigned to; the owner reads all", async () => {
    const accountantB1 = ctx("accountant", [B1]);
    const r = await inRollback(OWNER, async (tx) => {
      const e1 = await newEnrolment(tx, B1, SALES);
      const e2 = await newEnrolment(tx, B2, SALES);
      await pay(tx, e1, 1_000_000);
      await pay(tx, e2, 1_000_000);
      await accrue(tx);
      const both = await summary(tx, ctx("accountant"), { month: THIS });
      await as(tx, accountantB1);
      const one = await summary(tx, accountantB1, { month: THIS });
      const refusedB2 = await refused(() => getCommissionSummary({ tx }, accountantB1, { month: THIS, branchId: B2 }));
      await as(tx, OWNER);
      return { both, one, refusedB2, owner: await summary(tx, OWNER, { month: THIS }) };
    });
    expect(new Set(r.both.rows.map((x) => x.branchId))).toEqual(new Set([B1, B2]));
    expect(new Set(r.one.rows.map((x) => x.branchId))).toEqual(new Set([B1]));
    expect(r.refusedB2).toBeInstanceOf(ForbiddenError);
    expect(r.owner.totals).toEqual(r.both.totals);
  });

  it("HR and teachers get a 403 on all three reads", async () => {
    for (const role of NO_ACCESS) {
      const c = ctx(role);
      const r = await inRollback(c, async (tx) => ({
        summary: await refused(() => getCommissionSummary({ tx }, c, {})),
        lines: await refused(() => listCommissionLines({ tx }, c, {})),
        unassigned: await refused(() => listUnassignedPayments({ tx }, c, {})),
        garbage: await refused(() => getCommissionSummary({ tx }, c, { month: "nonsense" })),
      }));
      for (const [name, e] of Object.entries(r)) {
        expect(e, `${role} ${name}`).toBeInstanceOf(ForbiddenError);
        expect(e, `${role} ${name}`).toMatchObject({ reason: "role" });
      }
    }
  });

  it("sales get a 403 on the unassigned list", async () => {
    const c = ctx("sales");
    const e = await inRollback(c, (tx) => refused(() => listUnassignedPayments({ tx }, c, { month: THIS })));
    expect(e).toBeInstanceOf(ForbiddenError);
    expect(e).toMatchObject({ permission: "commission_unassigned.read", reason: "role" });
  });

  it("another center sees nothing of this one, and its branches are refused", async () => {
    const [bOwner] = B.users.filter((u) => u.role === "owner");
    const bBranches = B.branches.map((b) => b.id);
    const bCtx: Ctx = { tenantId: B.id, userId: bOwner.id, role: "owner", branchIds: bBranches };
    const r = await inRollback(OWNER, async (tx) => {
      const mine = await newEnrolment(tx, B2, SALES);
      const orphan = await newEnrolment(tx, B1, null);
      await pay(tx, mine, 1_000_000);
      const orphanPayment = await pay(tx, orphan, 1_000_000);
      await accrue(tx);
      await as(tx, bCtx);
      return {
        orphanPayment,
        summary: await summary(tx, bCtx, { month: THIS }),
        lines: await lines(tx, bCtx, { month: THIS }),
        unassigned: await unassigned(tx, bCtx, { month: THIS }),
        aBranch: await refused(() => getCommissionSummary({ tx }, bCtx, { branchId: B1 })),
        aBranchUnassigned: await refused(() => listUnassignedPayments({ tx }, bCtx, { branchId: B1 })),
      };
    });
    for (const row of r.summary.rows) expect(bBranches).toContain(row.branchId);
    for (const l of r.lines) expect(bBranches).toContain(l.branchId);
    expect(r.unassigned.map((p) => p.paymentId)).not.toContain(r.orphanPayment);
    expect(r.aBranch).toBeInstanceOf(ForbiddenError);
    expect(r.aBranchUnassigned).toBeInstanceOf(ForbiddenError);
  });
});

describe("months (the center's time zone)", () => {
  it("includes the 1st at local midnight and excludes the next 1st, for lines and for the unassigned list", async () => {
    // Ho Chi Minh City is UTC+7: 16:59 UTC on 31 Oct is 23:59 local, 17:00 UTC is 1 Nov 00:00 local.
    const at = {
      beforeStart: "2026-10-31T16:59:00Z",
      first: "2026-10-31T17:00:00Z",
      last: "2026-11-30T16:59:59Z",
      afterEnd: "2026-11-30T17:00:00Z",
    };
    const amounts = { beforeStart: 1_000_000, first: 2_000_000, last: 3_000_000, afterEnd: 4_000_000 };
    const r = await inRollback(OWNER, async (tx) => {
      const credited = await newEnrolment(tx, B2, SALES);
      const orphan = await newEnrolment(tx, B1, null);
      for (const k of Object.keys(at) as (keyof typeof at)[]) {
        await pay(tx, credited, amounts[k], at[k]);
        await pay(tx, orphan, amounts[k], at[k]);
      }
      await accrue(tx);
      return {
        nov: await lines(tx, OWNER, { month: "2026-11", salesUserId: SALES }),
        oct: await lines(tx, OWNER, { month: "2026-10", salesUserId: SALES }),
        dec: await lines(tx, OWNER, { month: "2026-12", salesUserId: SALES }),
        summary: await summary(tx, OWNER, { month: "2026-11" }),
        novOrphans: await unassigned(tx, OWNER, { month: "2026-11" }),
        octOrphans: await unassigned(tx, OWNER, { month: "2026-10" }),
        credited,
        orphan,
      };
    });
    const mine = (l: { enrolmentId: string; baseVnd: number }, id: string) => l.enrolmentId === id;
    expect(r.nov.filter((l) => mine(l, r.credited)).map((l) => l.baseVnd).sort()).toEqual([2_000_000, 3_000_000]);
    expect(r.nov.filter((l) => mine(l, r.credited)).map((l) => l.earnedOn).sort()).toEqual(["2026-11-01", "2026-11-30"]);
    expect(r.oct.filter((l) => mine(l, r.credited)).map((l) => l.baseVnd)).toEqual([1_000_000]);
    expect(r.dec.filter((l) => mine(l, r.credited)).map((l) => l.baseVnd)).toEqual([4_000_000]);
    expect(r.summary.rows.some((x) => x.salesUserId === SALES && x.baseVnd >= 5_000_000)).toBe(true);
    expect(r.novOrphans.filter((p) => p.enrolmentId === r.orphan).map((p) => p.amountVnd).sort()).toEqual([2_000_000, 3_000_000]);
    expect(r.octOrphans.filter((p) => p.enrolmentId === r.orphan).map((p) => p.amountVnd)).toEqual([1_000_000]);
  });

  it("defaults to the current month in the center's zone: 00:30 on 1 December there is still 30 November in UTC", async () => {
    const now = () => new Date("2026-11-30T17:30:00Z");
    const r = await inRollback(OWNER, async (tx) => ({
      s: data(await getCommissionSummary({ tx, now }, OWNER, {})),
      u: data(await listUnassignedPayments({ tx, now }, OWNER, {})),
      before: data(await getCommissionSummary({ tx, now: () => new Date("2026-11-30T16:59:00Z") }, OWNER, {})),
    }));
    expect(r.s.month).toBe("2026-12");
    expect(r.before.month).toBe("2026-11");
    expect(r.u).toBeDefined();
  });

  it("refuses a month that is not YYYY-MM", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      summary: await getCommissionSummary({ tx }, OWNER, { month: "2026-13" }),
      lines: await listCommissionLines({ tx }, OWNER, { month: "12/2026" }),
      unassigned: await listUnassignedPayments({ tx }, OWNER, { month: "2026-12-01" }),
      extra: await getCommissionSummary({ tx }, OWNER, { month: "2026-12", sneaky: true }),
    }));
    for (const k of ["summary", "lines", "unassigned"] as const) expect(r[k], k).toMatchObject({ ok: false, error: { code: "commission.month_invalid" } });
    expect(r.extra).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });
});

describe("voids and refunds (AC2)", () => {
  it("a void and a refund lower the total of the month they are made in, not the month of the payment", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const e = await newEnrolment(tx, B2, SALES);
      const p = await pay(tx, e, 3_000_000, `${PREV}-15T05:00:00Z`);
      await pay(tx, e, 2_000_000, `${PREV}-16T05:00:00Z`);
      await accrue(tx);
      const mine = (s: Awaited<ReturnType<typeof summary>>) => s.rows.filter((x) => x.salesUserId === SALES).reduce((n, x) => n + x.amountVnd, 0);
      const prevBefore = mine(await summary(tx, OWNER, { month: PREV }));
      const thisBefore = mine(await summary(tx, OWNER, { month: THIS }));
      await tx.execute(sql`select * from app_void_payment(${p}::uuid, 'Nhập sai (mẫu)')`);
      await accrue(tx);
      const prevAfterVoid = mine(await summary(tx, OWNER, { month: PREV }));
      const thisAfterVoid = mine(await summary(tx, OWNER, { month: THIS }));
      await refundNow(tx, e, 1_000_000);
      await accrue(tx);
      const thisAfterRefund = mine(await summary(tx, OWNER, { month: THIS }));
      const kinds = (await lines(tx, OWNER, { month: THIS, salesUserId: SALES })).filter((l) => l.enrolmentId === e);
      const salesView = await lines(tx, ctx("sales"), { month: THIS });
      return { prevBefore, thisBefore, prevAfterVoid, thisAfterVoid, thisAfterRefund, kinds, salesView: salesView.filter((l) => l.enrolmentId === e) };
    });
    expect(r.prevAfterVoid).toBe(r.prevBefore);
    expect(r.thisAfterVoid).toBeLessThan(r.thisBefore);
    expect(r.thisAfterRefund).toBeLessThan(r.thisAfterVoid);
    expect(r.kinds.map((l) => l.kind).sort()).toEqual(["payment_void", "refund"]);
    for (const l of r.kinds) {
      expect(l.amountVnd).toBeLessThan(0);
      expect(l.baseVnd).toBeLessThan(0);
    }
    // The void line names the receipt of the payment it reverses; a refund has none.
    expect(r.kinds.find((l) => l.kind === "payment_void")!.receiptNumber).toMatch(/\d/);
    expect(r.kinds.find((l) => l.kind === "refund")!.receiptNumber).toBeNull();
    expect(r.salesView.map((l) => l.kind).sort()).toEqual(["payment_void", "refund"]);
  });
});

describe("pending count", () => {
  it("counts requests the job has not handled: sales their own enrolments, others their branches", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      const base = { sales: await summary(tx, ctx("sales")), owner: await summary(tx, OWNER), bm: await summary(tx, bm) };
      const mine = await newEnrolment(tx, B2, SALES);
      const theirs = await newEnrolment(tx, B2, OWNER_ID);
      await pay(tx, mine, 1_000_000);
      await pay(tx, theirs, 1_000_000);
      await as(tx, ctx("sales"));
      const sales = await summary(tx, ctx("sales"));
      await as(tx, bm);
      const manager = await summary(tx, bm);
      await as(tx, OWNER);
      const owner = await summary(tx, OWNER);
      await accrue(tx);
      return { base, sales, manager, owner, after: await summary(tx, OWNER) };
    });
    expect(r.sales.pendingCount - r.base.sales.pendingCount).toBe(1);
    expect(r.owner.pendingCount - r.base.owner.pendingCount).toBe(2);
    // The manager works at branch 1; both payments are at branch 2.
    expect(r.manager.pendingCount).toBe(r.base.bm.pendingCount);
    expect(r.after.pendingCount).toBe(0);
  });
});

describe("unassigned payments (AC4, defaults rows 165 and 168)", () => {
  it("a payment on an enrolment without a salesperson appears for the owner and the branch's manager and accountant, then disappears once voided", async () => {
    const bm = ctx("branch_manager");
    const accountantB2 = ctx("accountant", [B2]);
    const r = await inRollback(OWNER, async (tx) => {
      const orphan = await newEnrolment(tx, B1, null);
      const credited = await newEnrolment(tx, B1, SALES);
      const payment = await pay(tx, orphan, 1_500_000);
      const creditedPayment = await pay(tx, credited, 700_000);
      await accrue(tx);
      const ids = async (c: Ctx) => (await unassigned(tx, c, { month: THIS })).map((p) => p.paymentId);
      const owner = await unassigned(tx, OWNER, { month: THIS });
      await as(tx, bm);
      const manager = await ids(bm);
      await as(tx, accountantB2);
      const otherBranch = await ids(accountantB2);
      await as(tx, OWNER);
      const filtered = (await unassigned(tx, OWNER, { month: THIS, branchId: B2 })).map((p) => p.paymentId);
      await tx.execute(sql`select * from app_void_payment(${payment}::uuid, 'Nhập sai (mẫu)')`);
      await accrue(tx);
      return { payment, creditedPayment, owner, manager, otherBranch, filtered, after: await ids(OWNER) };
    });
    const row = r.owner.find((p) => p.paymentId === r.payment)!;
    expect(row).toMatchObject({ amountVnd: 1_500_000, branchId: B1, studentName: "Học Viên Đọc Hoa Hồng (Mẫu)" });
    expect(row.receiptNumber).toMatch(/\d/);
    expect(new Date(row.paidAt).toISOString()).toBe(row.paidAt);
    expect(r.owner.map((p) => p.paymentId)).not.toContain(r.creditedPayment);
    expect(r.manager).toContain(r.payment);
    expect(r.otherBranch).not.toContain(r.payment);
    expect(r.filtered).not.toContain(r.payment);
    expect(r.after).not.toContain(r.payment);
  });
});

describe("unassigned list edge cases", () => {
  it("a student who left the viewer's branches still has a name or a neutral flag in the unassigned list", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      const orphan = await newEnrolment(tx, B1, null);
      const payment = await pay(tx, orphan, 900_000);
      await accrue(tx);
      await transferTo(tx, orphan, B2);
      await as(tx, bm);
      return { payment, list: await unassigned(tx, bm, { month: THIS }) };
    });
    const row = r.list.find((p) => p.paymentId === r.payment);
    expect(row, "payment still listed").toBeDefined();
    // The branch manager reads the former-branch copy (app_can_read_finance), so the name is kept.
    expect(row!.studentName).toBe("Học Viên Đọc Hoa Hồng (Mẫu)");
    expect(row!.studentMovedAway).toBe(false);
  });

  it("commission lines of a moved student keep the name for finance roles and are flagged for sales (no copy readable)", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      const e = await newEnrolment(tx, B1, SALES);
      await pay(tx, e, 900_000);
      await accrue(tx);
      await transferTo(tx, e, B2);
      await as(tx, bm);
      const forBm = (await lines(tx, bm, { month: THIS })).find((l) => l.enrolmentId === e);
      await as(tx, ctx("sales"));
      const forSales = (await lines(tx, ctx("sales"), { month: THIS })).find((l) => l.enrolmentId === e);
      return { forBm, forSales };
    });
    expect(r.forBm).toMatchObject({ studentName: "Học Viên Đọc Hoa Hồng (Mẫu)", studentMovedAway: false });
    if (r.forSales) expect(r.forSales).toMatchObject({ studentName: "", studentMovedAway: true });
  });

  it("a branch-limited accountant sees the unassigned payments of their branch only", async () => {
    const acc = ctx("accountant", [B1]);
    const r = await inRollback(OWNER, async (tx) => {
      const p1 = await pay(tx, await newEnrolment(tx, B1, null), 500_000);
      const p2 = await pay(tx, await newEnrolment(tx, B2, null), 500_000);
      await accrue(tx);
      await as(tx, acc);
      return { p1, p2, list: (await unassigned(tx, acc, { month: THIS })).map((p) => p.paymentId) };
    });
    expect(r.list).toContain(r.p1);
    expect(r.list).not.toContain(r.p2);
  });
});

describe("rate and fixed amount for sales (defaults rows 36, 167)", () => {
  it("are null for sales while the center hides the rules, and shown once it turns the setting on; managers and the owner always see them", async () => {
    const salesCtx = ctx("sales");
    const r = await inRollback(OWNER, async (tx) => {
      const e = await newEnrolment(tx, B2, SALES);
      await pay(tx, e, 2_000_000);
      await accrue(tx);
      // A refund line records the fixed share it takes back (#264), so it too carries a fixed amount.
      await refundNow(tx, e, 1_000_000);
      await accrue(tx);
      const mineOf = (ls: Awaited<ReturnType<typeof lines>>) => ls.filter((l) => l.enrolmentId === e);
      await as(tx, salesCtx);
      const hidden = mineOf(await lines(tx, salesCtx, { month: THIS }));
      await setSetting(tx, "commission.sales_see_rules", true, salesCtx);
      const shown = mineOf(await lines(tx, salesCtx, { month: THIS }));
      await setSetting(tx, "commission.sales_see_rules", false, OWNER);
      const owner = mineOf(await lines(tx, OWNER, { month: THIS }));
      return { hidden, shown, owner };
    });
    const kind = (ls: typeof r.hidden, k: string) => ls.find((l) => l.kind === k)!;
    expect(r.hidden).toHaveLength(2);
    for (const l of r.hidden) expect(l, l.kind).toMatchObject({ percentBp: null, fixedVnd: null });
    expect(kind(r.hidden, "payment").amountVnd).toBeGreaterThan(0);
    expect(kind(r.shown, "payment")).toMatchObject({ percentBp: 500, fixedVnd: 100_000 });
    expect(kind(r.owner, "payment")).toMatchObject({ percentBp: 500, fixedVnd: 100_000 });
    // The refund line's fixed share is negative for the owner, and still hidden from sales when the rules are.
    expect(kind(r.owner, "refund").fixedVnd).toBeLessThan(0);
    expect(kind(r.shown, "refund").fixedVnd).toBe(kind(r.owner, "refund").fixedVnd);
  });
});
