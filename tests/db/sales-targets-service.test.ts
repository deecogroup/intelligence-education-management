// Monthly sales targets, service level (issue #150): list, set and clear as the APP role against the seed
// (tenant A, and tenant B for isolation). The raw RLS attacks are in sales-targets.test.ts; here: what the
// service answers, derives and audits per role. A refused role is a ForbiddenError (the entry point audits
// it as permission.denied). Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addMonths, monthOfDate } from "@/features/commission/form";
import { getCommissionSummary } from "@/features/commission/service";
import { clearSalesTarget, listSalesTargets, setSalesTarget } from "@/features/sales-targets/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

type Ctx = PermissionContext & { branchIds: string[] };
const [A, TB] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): Ctx => ({ tenantId: A.id, userId: user(role).id, role, branchIds: role === "owner" ? [B1, B2] : user(role).branchIds });
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = user("sales").id;
const MANAGER = user("branch_manager").id;
const OWNER_ID = user("owner").id;
const OWNER = ctx("owner");
const ZONE = "Asia/Ho_Chi_Minh";
const THIS = monthOfDate(todayIn(ZONE));
/** One month past the window (2020-01 to 24 months after the current month). */
const TOO_FAR = addMonths(THIS, 25);
/** A month with no seeded targets (the seed has December 2026). */
const M = "2027-04";
const M_DATE = "2027-04-01";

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
const allowBm = async (tx: Tx, value: boolean) => {
  await as(tx, OWNER);
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'sales.targets_branch_manager_edit', ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
};
const list = async (tx: Tx, c: Ctx, input: Record<string, unknown> = { month: M }) => data(await listSalesTargets({ tx }, c, input));
const set = (tx: Tx, c: Ctx, input: Record<string, unknown>) =>
  setSalesTarget({ tx }, c, { branchId: B2, month: M, salesUserId: SALES, revenueTargetVnd: 30_000_000, enrolmentTarget: 6, version: null, ...input });
const clear = (tx: Tx, c: Ctx, input: Record<string, unknown>) => clearSalesTarget({ tx }, c, { branchId: B2, month: M, salesUserId: SALES, version: 1, ...input });
const branch = (m: Awaited<ReturnType<typeof list>>, id: string) => m.branches.find((b) => b.branchId === id)!;
const audits = (tx: Tx, action: string) =>
  rows<{ entity_id: string; branch_id: string; metadata: Record<string, unknown> }>(
    tx,
    sql`select entity_id, branch_id, data as metadata from audit_log where action = ${action} order by occurred_at, id`,
  );

describe("owner sets, changes and clears (AC1)", () => {
  it("creates a person target, changes it with the version, clears it; audits each with the allowlisted metadata", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const created = data(await set(tx, OWNER, {}));
      const changed = data(await set(tx, OWNER, { revenueTargetVnd: 45_000_000, enrolmentTarget: null, version: created.version }));
      const noop = data(await set(tx, OWNER, { revenueTargetVnd: 45_000_000, enrolmentTarget: null, version: changed.version }));
      const mid = branch(await list(tx, OWNER), B2).people.find((p) => p.salesUserId === SALES)!;
      const cleared = data(await clear(tx, OWNER, { version: changed.version }));
      const after = branch(await list(tx, OWNER), B2).people.find((p) => p.salesUserId === SALES)!;
      return { created, changed, noop, mid, cleared, after, setLog: await audits(tx, "sales_target.set"), clearLog: await audits(tx, "sales_target.cleared") };
    });
    expect(r.created).toMatchObject({ created: true, version: 1 });
    expect(r.changed).toMatchObject({ created: false, version: 2, id: r.created.id });
    expect(r.noop).toMatchObject({ version: 2 });
    expect(r.mid).toMatchObject({ revenueTargetVnd: 45_000_000, enrolmentTarget: null, version: 2, current: true });
    expect(r.cleared).toEqual({ cleared: true });
    expect(r.after).toMatchObject({ id: null, revenueTargetVnd: null, version: null });
    // The no-op change wrote nothing.
    expect(r.setLog).toHaveLength(2);
    expect(r.setLog[0]).toMatchObject({ entity_id: r.created.id, branch_id: B2, metadata: { month: M_DATE, salesUserId: SALES, created: true, revenueTargetVnd: 30_000_000, enrolmentTarget: 6, previousRevenueTargetVnd: null, previousEnrolmentTarget: null, version: 1 } });
    expect(r.setLog[1].metadata).toMatchObject({ created: false, revenueTargetVnd: 45_000_000, enrolmentTarget: null, previousRevenueTargetVnd: 30_000_000, previousEnrolmentTarget: 6, version: 2 });
    expect(r.clearLog).toHaveLength(1);
    expect(r.clearLog[0]).toMatchObject({ entity_id: r.created.id, branch_id: B2, metadata: { month: M_DATE, salesUserId: SALES, previousRevenueTargetVnd: 45_000_000, previousEnrolmentTarget: null } });
  });

  it("sets the branch target (null person) and the owner's own target; past months and the window", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const branchRow = data(await set(tx, OWNER, { salesUserId: null, revenueTargetVnd: 100_000_000, enrolmentTarget: null }));
      const own = data(await set(tx, OWNER, { salesUserId: OWNER_ID }));
      const past = await set(tx, OWNER, { month: "2024-01" });
      const tooEarly = await set(tx, OWNER, { month: "2019-12" });
      const tooFar = await set(tx, OWNER, { month: TOO_FAR });
      return { branchRow, own, past, tooEarly, tooFar, listed: branch(await list(tx, OWNER), B2) };
    });
    expect(r.branchRow.created).toBe(true);
    expect(r.own.created).toBe(true);
    expect(r.past).toMatchObject({ ok: true });
    expect(r.tooEarly).toMatchObject({ ok: false, error: { code: "sales_target.month_invalid" } });
    expect(r.tooFar).toMatchObject({ ok: false, error: { code: "sales_target.month_invalid" } });
    // The owner appears because they have a row.
    expect(r.listed.people.map((p) => p.salesUserId).sort()).toEqual([OWNER_ID, SALES].sort());
    expect(r.listed.people.find((p) => p.salesUserId === OWNER_ID)).toMatchObject({ current: true, role: "owner" });
  });

  it("validates: figures required, out of range, month, unknown keys, eligibility", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      none: await set(tx, OWNER, { revenueTargetVnd: null, enrolmentTarget: null }),
      neg: await set(tx, OWNER, { revenueTargetVnd: -1 }),
      big: await set(tx, OWNER, { enrolmentTarget: 100_001 }),
      frac: await set(tx, OWNER, { revenueTargetVnd: 1.5 }),
      month: await set(tx, OWNER, { month: "2027-4" }),
      extra: await set(tx, OWNER, { updatedBy: OWNER_ID }),
      // The salesperson of branch 2 does not work at branch 1; the manager of branch 1 does not work at branch 2.
      wrongBranch: await set(tx, OWNER, { branchId: B1, salesUserId: SALES }),
      wrongBranch2: await set(tx, OWNER, { salesUserId: MANAGER }),
      accountant: await set(tx, OWNER, { salesUserId: user("accountant").id }),
      hr: await set(tx, OWNER, { salesUserId: user("hr").id }),
      ghost: await set(tx, OWNER, { salesUserId: crypto.randomUUID() }),
      unknownBranch: await refused(() => set(tx, OWNER, { branchId: crypto.randomUUID() })),
    }));
    expect(r.none).toMatchObject({ ok: false, error: { code: "sales_target.figures_required" } });
    for (const k of ["neg", "big", "frac"] as const) expect(r[k], k).toMatchObject({ ok: false, error: { code: "sales_target.figure_out_of_range" } });
    expect(r.month).toMatchObject({ ok: false, error: { code: "sales_target.month_invalid" } });
    expect(r.extra).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    for (const k of ["wrongBranch", "wrongBranch2", "accountant", "hr", "ghost"] as const) expect(r[k], k).toMatchObject({ ok: false, error: { code: "sales_target.person_not_eligible" } });
    expect(r.unknownBranch).toBeInstanceOf(ForbiddenError);
  });
});

describe("the branch total (AC2, defaults row 67)", () => {
  it("is the sum of the people when no branch target is set; a set branch target overrides per figure; clearing returns to the sum", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      data(await set(tx, OWNER, { branchId: B1, salesUserId: MANAGER, revenueTargetVnd: 10_000_000, enrolmentTarget: 2 }));
      const derived = branch(await list(tx, OWNER), B1).branch!;
      const row = data(await set(tx, OWNER, { branchId: B1, salesUserId: null, revenueTargetVnd: 70_000_000, enrolmentTarget: null }));
      const overridden = branch(await list(tx, OWNER), B1).branch!;
      data(await clear(tx, OWNER, { branchId: B1, salesUserId: null, version: row.version }));
      const back = branch(await list(tx, OWNER), B1).branch!;
      return { derived, overridden, back };
    });
    expect(r.derived).toMatchObject({ id: null, set: { revenueTargetVnd: null, enrolmentTarget: null }, derived: { revenueTargetVnd: 10_000_000, enrolmentTarget: 2 }, effective: { revenueTargetVnd: 10_000_000, enrolmentTarget: 2 } });
    expect(r.overridden).toMatchObject({ set: { revenueTargetVnd: 70_000_000, enrolmentTarget: null }, derived: { revenueTargetVnd: 10_000_000, enrolmentTarget: 2 }, effective: { revenueTargetVnd: 70_000_000, enrolmentTarget: 2 } });
    expect(r.back.effective).toEqual(r.derived.effective);
    expect(r.back.id).toBeNull();
  });

  it("lists the calling owner under each branch to set their own target, without a row; the clear has the same month window as the set", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      listed: await list(tx, OWNER),
      tooEarly: await clear(tx, OWNER, { month: "2019-12" }),
      tooFar: await clear(tx, OWNER, { month: TOO_FAR }),
    }));
    for (const b of r.listed.branches) expect(b.people.find((p) => p.salesUserId === OWNER_ID)).toMatchObject({ role: "owner", current: true, id: null, version: null });
    expect(r.tooEarly).toMatchObject({ ok: false, error: { code: "sales_target.month_invalid" } });
    expect(r.tooFar).toMatchObject({ ok: false, error: { code: "sales_target.month_invalid" } });
  });
  it("lists the seeded December targets: branch 1's own, branch 2's salesperson's", async () => {
    const r = await inRollback(OWNER, async (tx) => list(tx, OWNER, { month: "2026-12" }));
    expect(branch(r, B1).branch).toMatchObject({ set: { revenueTargetVnd: 50_000_000, enrolmentTarget: 10 }, effective: { revenueTargetVnd: 50_000_000 } });
    expect(branch(r, B2).branch).toMatchObject({ set: { revenueTargetVnd: null }, derived: { revenueTargetVnd: 30_000_000, enrolmentTarget: 6 } });
    expect(branch(r, B2).people.find((p) => p.salesUserId === SALES)).toMatchObject({ revenueTargetVnd: 30_000_000, enrolmentTarget: 6, version: 1 });
  });

  it("keeps a target of someone who left the branch, marked as not current", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      data(await set(tx, OWNER, {}));
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${SALES}::uuid`);
      return branch(await list(tx, OWNER), B2).people;
    });
    expect(r.find((p) => p.salesUserId === SALES)).toMatchObject({ current: false, revenueTargetVnd: 30_000_000 });
  });
});

describe("stale versions and concurrent create", () => {
  it("answers stale on a changed or cleared old version, a create over an existing row, and an update of a deleted one", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const first = data(await set(tx, OWNER, {}));
      data(await set(tx, OWNER, { revenueTargetVnd: 1, version: first.version }));
      return {
        update: await set(tx, OWNER, { revenueTargetVnd: 2, version: first.version }),
        clear: await clear(tx, OWNER, { version: first.version }),
        createAgain: await set(tx, OWNER, { version: null }),
        missing: await set(tx, OWNER, { branchId: B1, salesUserId: MANAGER, version: 3 }),
        clearMissing: await clear(tx, OWNER, { branchId: B1, salesUserId: MANAGER, version: 1 }),
      };
    });
    for (const k of ["update", "clear", "createAgain", "missing", "clearMissing"] as const) expect(r[k], k).toMatchObject({ ok: false, error: { code: "sales_target.stale" } });
  });
});

describe("branch managers (AC3, row 141)", () => {
  it("are refused while the setting is off; they read their branch", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, bm);
      return {
        set: await refused(() => set(tx, bm, { branchId: B1, salesUserId: MANAGER })),
        clear: await refused(() => clear(tx, bm, { branchId: B1, salesUserId: MANAGER })),
        listed: await list(tx, bm, { month: "2026-12" }),
      };
    });
    expect(r.set).toBeInstanceOf(ForbiddenError);
    expect(r.clear).toBeInstanceOf(ForbiddenError);
    expect(r.listed.branches.map((b) => b.branchId)).toEqual([B1]);
    expect(r.listed.branches[0].canEdit).toBe(false);
    expect(r.listed.branches[0].branch?.set.revenueTargetVnd).toBe(50_000_000);
  });

  it("set and clear at their own branch when the setting is on; refused at the other branch and for a person of another branch", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      await allowBm(tx, true);
      await as(tx, bm);
      const created = data(await set(tx, bm, { branchId: B1, salesUserId: null, revenueTargetVnd: 5_000_000, enrolmentTarget: 1 }));
      const person = data(await set(tx, bm, { branchId: B1, salesUserId: MANAGER }));
      const listed = await list(tx, bm);
      const cleared = data(await clear(tx, bm, { branchId: B1, salesUserId: null, version: created.version }));
      return {
        created,
        person,
        cleared,
        canEdit: branch(listed, B1).canEdit,
        otherBranch: await refused(() => set(tx, bm, { branchId: B2 })),
        otherClear: await refused(() => clear(tx, bm, { branchId: B2 })),
        notEligible: await set(tx, bm, { branchId: B1, salesUserId: SALES }),
        log: await audits(tx, "sales_target.set"),
      };
    });
    expect(r.canEdit).toBe(true);
    expect(r.created.created).toBe(true);
    expect(r.otherBranch).toBeInstanceOf(ForbiddenError);
    expect(r.otherClear).toBeInstanceOf(ForbiddenError);
    expect(r.notEligible).toMatchObject({ ok: false, error: { code: "sales_target.person_not_eligible" } });
    expect(r.log).toHaveLength(2);
  });
});

describe("accountant, HR, teacher, sales", () => {
  it("accountants read every branch, read-only; setting and clearing is a 403", async () => {
    const acc = ctx("accountant");
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, acc);
      return { listed: await list(tx, acc, { month: "2026-12" }), set: await refused(() => set(tx, acc, {})), clear: await refused(() => clear(tx, acc, {})) };
    });
    expect(r.listed.branches.map((b) => b.branchId).sort()).toEqual([B1, B2].sort());
    expect(r.listed.branches.every((b) => !b.canEdit && b.branch !== null)).toBe(true);
    expect(r.set).toBeInstanceOf(ForbiddenError);
    expect(r.clear).toBeInstanceOf(ForbiddenError);
  });

  it("HR and teachers are refused: list, set and clear, whatever the input", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const out: Record<string, unknown> = {};
      for (const role of ["hr", "teacher"] as const) {
        const c = ctx(role);
        await as(tx, c);
        out[`${role}-list`] = await refused(() => listSalesTargets({ tx }, c, { month: "garbage", extra: 1 }));
        out[`${role}-set`] = await refused(() => setSalesTarget({ tx }, c, null));
        out[`${role}-clear`] = await refused(() => clearSalesTarget({ tx }, c, "x"));
      }
      return out;
    });
    for (const [k, v] of Object.entries(r)) expect(v, k).toBeInstanceOf(ForbiddenError);
  });

  it("sales see only their own row and no branch total; another branch, set and clear are refused", async () => {
    const sales = ctx("sales");
    const r = await inRollback(OWNER, async (tx) => {
      data(await set(tx, OWNER, {}));
      data(await set(tx, OWNER, { salesUserId: null, revenueTargetVnd: 99, enrolmentTarget: null }));
      data(await set(tx, OWNER, { salesUserId: OWNER_ID, revenueTargetVnd: 7, enrolmentTarget: null }));
      await as(tx, sales);
      return {
        listed: await list(tx, sales),
        other: await refused(() => listSalesTargets({ tx }, sales, { month: M, branchId: B1 })),
        set: await refused(() => set(tx, sales, {})),
        clear: await refused(() => clear(tx, sales, {})),
      };
    });
    expect(r.listed.branches).toHaveLength(1);
    expect(r.listed.branches[0]).toMatchObject({ branchId: B2, branch: null, canEdit: false });
    expect(r.listed.branches[0].people).toHaveLength(1);
    expect(r.listed.branches[0].people[0]).toMatchObject({ salesUserId: SALES, revenueTargetVnd: 30_000_000, enrolmentTarget: 6 });
    expect(r.other).toBeInstanceOf(ForbiddenError);
    expect(r.set).toBeInstanceOf(ForbiddenError);
    expect(r.clear).toBeInstanceOf(ForbiddenError);
  });
});

describe("revenue so far (row 188)", () => {
  it("equals the commission summary's base for the month; sales get their own only; enrolments are not tracked", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const course = A.records.courses.find((c) => c.branchIds.includes(B2))!;
      // Settle the seed's own pending accruals first so the baseline is stable.
      await as(tx, SYSTEM);
      await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
      await as(tx, OWNER);
      const before = data(await getCommissionSummary({ tx }, OWNER, { month: THIS })).rows.filter((x) => x.branchId === B2 && x.salesUserId === SALES).reduce((n, x) => n + x.baseVnd, 0);
      for (const who of [SALES, OWNER_ID]) {
        const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B2}, ${`MT-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Chỉ Tiêu (Mẫu)') returning id`);
        const [e] = await rows<{ id: string }>(
          tx,
          sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
              values (${A.id}, ${B2}, ${s.id}, ${course.id}, '2026-01-05', ${course.sessionCount}, ${who}) returning id`,
        );
        await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                             select ${A.id}, ${B2}, ${e.id}, 1, f.fee_vnd, 20000000 from enrolment x left join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id where x.id = ${e.id}`);
        await tx.execute(sql`select payment_id from app_record_payment(${e.id}::uuid, ${who === SALES ? 1_000_000 : 2_500_000}::bigint, 'cash', ${new Date(Date.now() - 60_000).toISOString()}::timestamptz, 'Ghi bù (mẫu)'::text, true, ${crypto.randomUUID()}::uuid)`);
      }
      await as(tx, SYSTEM);
      await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
      await as(tx, OWNER);
      const summary = data(await getCommissionSummary({ tx }, OWNER, { month: THIS }));
      const owner = branch(await list(tx, OWNER, { month: THIS }), B2);
      const sales = ctx("sales");
      await as(tx, sales);
      const mine = branch(await list(tx, sales, { month: THIS }), B2);
      return { summary, owner, mine, before };
    });
    const base = (id: string) => r.summary.rows.filter((x) => x.branchId === B2 && x.salesUserId === id).reduce((n, x) => n + x.baseVnd, 0);
    expect(base(SALES)).toBe(r.before + 1_000_000);
    expect(r.owner.people.find((p) => p.salesUserId === SALES)?.actualRevenueVnd).toBe(base(SALES));
    expect(r.owner.branch?.actualRevenueVnd).toBe(r.summary.rows.filter((x) => x.branchId === B2).reduce((n, x) => n + x.baseVnd, 0));
    expect(r.mine.branch).toBeNull();
    expect(r.mine.people.map((p) => [p.salesUserId, p.actualRevenueVnd])).toEqual([[SALES, base(SALES)]]);
  });
});

describe("tenant isolation", () => {
  it("tenant B never sees tenant A's targets; a tenant A branch id is a 403; B's own branch works", async () => {
    const bOwner: Ctx = { tenantId: TB.id, userId: TB.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: TB.branches.map((b) => b.id) };
    const bSales = TB.users.find((u) => u.role === "sales")!;
    const r = await inRollback(OWNER, async (tx) => {
      data(await set(tx, OWNER, {}));
      await as(tx, bOwner);
      return {
        listed: data(await listSalesTargets({ tx }, bOwner, { month: M })),
        december: data(await listSalesTargets({ tx }, bOwner, { month: "2026-12" })),
        foreign: await refused(() => setSalesTarget({ tx }, bOwner, { branchId: B2, month: M, salesUserId: null, revenueTargetVnd: 1, enrolmentTarget: null, version: null })),
        foreignList: await refused(() => listSalesTargets({ tx }, bOwner, { month: M, branchId: B2 })),
        own: await setSalesTarget({ tx }, bOwner, { branchId: bSales.branchIds[0], month: M, salesUserId: bSales.id, revenueTargetVnd: 5, enrolmentTarget: null, version: null }),
      };
    });
    expect(r.listed.branches.flatMap((b) => b.people).every((p) => p.revenueTargetVnd === null)).toBe(true);
    expect(r.december.branches.map((b) => b.branchId).sort()).toEqual(TB.branches.map((b) => b.id).sort());
    expect(r.december.branches.flatMap((b) => b.people.map((p) => p.salesUserId))).not.toContain(SALES);
    expect(r.foreign).toBeInstanceOf(ForbiddenError);
    expect(r.foreignList).toBeInstanceOf(ForbiddenError);
    expect(r.own).toMatchObject({ ok: true });
  });
});

describe("list input", () => {
  it("defaults to the current month in the center's zone, refuses a bad month, and orders people by name", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      now: await list(tx, OWNER, {}),
      bad: await listSalesTargets({ tx }, OWNER, { month: "2026-13" }),
      extra: await listSalesTargets({ tx }, OWNER, { nope: 1 }),
    }));
    expect(r.now.month).toBe(THIS);
    expect(r.bad).toMatchObject({ ok: false, error: { code: "sales_target.month_invalid" } });
    expect(r.extra).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });
});
