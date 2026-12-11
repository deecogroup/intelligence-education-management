// Teacher pay rate services (issue #141): listPayRates, createPayRates, updatePayRate, deletePayRate and
// previewPayRate against the seeded database as the APP role. Every test runs in a transaction that is rolled
// back. The database rules themselves (pick order, guards, policies) are in pay-rates.test.ts and
// pay-waiting-lists.test.ts; here: who may do what (403 before anything is looked up), "all branches", the
// version checks, the error mapping, the audit entries, and that a preview of an unsaved rate keeps nothing.
// Seed (makePay): teacher 1 (the teacher login) teaches at both branches with a general 250 000 per-session rate
// from 2020-01-01 at each; teacher 2 (branch 1) a "B1" level rate; teacher 3 (branch 2) a course rate. An approved
// period 2020-01 and an open one 2020-02.
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createPayRates, deletePayRate, getOwnTeacherId, listPayRates, listPayTeachers, mapPayRateError, previewPayRate, updatePayRate } from "@/features/pay-rates/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): Ctx => ({ tenantId: A.id, userId: user(role).id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds });
const OWNER_B: Ctx = {
  tenantId: B.id,
  userId: B.users.find((u) => u.role === "owner")!.id,
  role: "owner",
  branchIds: B.branches.map((b) => b.id),
};
const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);
const STARTERS = A.records.courses.find((c) => c.level === "Starters" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const COURSE_B1 = A.records.courses.find((c) => c.branchIds.includes(B1) && !c.branchIds.includes(B2))!;
const rateOf = (teacherId: string, branchId: string) => A.records.pay.rates.find((r) => r.teacherId === teacherId && r.branchId === branchId)!;
const TZ = "Asia/Ho_Chi_Minh";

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
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const isForbidden = (e: unknown) => e instanceof ForbiddenError;
const okData = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const errOf = (r: { ok: boolean; error?: { code: string; fields?: Record<string, string> } }) => {
  expect(r.ok).toBe(false);
  return r.error!;
};
const audits = (tx: Tx, action: string) => rows<{ branch_id: string; entity_id: string; metadata: Record<string, unknown> }>(tx, sql`select branch_id, entity_id, data as metadata from audit_log where action = ${action} order by id`);
const versionOf = async (tx: Tx, id: string) => (await rows<{ version: number }>(tx, sql`select version from pay_rate where id = ${id}`))[0].version;
const countRates = async (tx: Tx) => Number((await rows<{ n: string }>(tx, sql`select count(*)::text as n from pay_rate`))[0].n);

const HR = ctx("hr");
const create = (tx: Tx, body: Record<string, unknown>, c: Ctx = HR) =>
  createPayRates({ tx }, c, { teacherId: T1, branchIds: [B1], unit: "per_session", amountVnd: 300_000, effectiveFrom: "2027-01-01", ...body });

// A November 2026 period and a draft or approved statement with one session line that uses a rate.
async function useRate(tx: Tx, rate: { id: string; unit: string; amountVnd: number }, branchId: string, teacherId: string, approve: boolean) {
  const [p] =
    (await rows<{ id: string }>(tx, sql`select id from payroll_period where starts_on = '2026-11-01'`))[0] === undefined
      ? await rows<{ id: string }>(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-01', '2026-11-30') returning id`)
      : await rows<{ id: string }>(tx, sql`select id from payroll_period where starts_on = '2026-11-01'`);
  const [st] = await rows<{ id: string }>(tx, sql`insert into pay_statement (tenant_id, branch_id, period_id, teacher_id) values (${A.id}, ${branchId}, ${p.id}, ${teacherId}) returning id`);
  const [s] = await rows<{ id: string }>(
    tx,
    sql`select id from class_session where branch_id = ${branchId} and coalesce(substitute_teacher_id, teacher_id) = ${teacherId} and status = 'taught'
          and (starts_at at time zone ${TZ})::date between '2026-11-01' and '2026-11-30' order by starts_at, id limit 1`,
  );
  await tx.execute(
    sql`insert into pay_statement_line (tenant_id, branch_id, statement_id, teacher_id, kind, class_session_id, pay_rate_id, unit, quantity, rate_vnd, amount_vnd)
        values (${A.id}, ${branchId}, ${st.id}, ${teacherId}, 'session', ${s.id}, ${rate.id}, ${rate.unit}, 1, ${rate.amountVnd}, ${rate.amountVnd})`,
  );
  if (approve) await tx.execute(sql`update pay_statement set status = 'approved', version = version + 1 where id = ${st.id}`);
}

describe("who may read the rates (AC4)", () => {
  it("owner, HR and the accountant see both branches and may edit; the manager sees branch 1 read-only", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, Awaited<ReturnType<typeof listPayRates>>> = {};
      for (const role of ["owner", "hr", "accountant", "branch_manager"] as const) {
        await as(tx, ctx(role));
        out[role] = await listPayRates({ tx }, ctx(role), { teacherId: T1 });
      }
      return out;
    });
    for (const role of ["owner", "hr", "accountant"] as const) {
      const s = okData(r[role]);
      expect(s.canEdit, role).toBe(true);
      expect(s.branches.map((b) => b.id).sort(), role).toEqual([B1, B2].sort());
      expect(s.rates.map((x) => x.id).sort(), role).toEqual([rateOf(T1, B1).id, rateOf(T1, B2).id].sort());
      expect(s.rates.every((x) => x.canEdit && x.canDelete && x.phase === "current" && !x.inUse && !x.locked), role).toBe(true);
      expect(s.lastApprovedPeriodEnd).toBe("2020-01-31");
      expect(s.levels).toContain("Starters");
    }
    const m = okData(r.branch_manager);
    expect(m.canEdit).toBe(false);
    expect(m.branches.map((b) => b.id)).toEqual([B1]);
    expect(m.rates.map((x) => x.branchId)).toEqual([B1]);
    expect(m.rates.every((x) => !x.canEdit && !x.canDelete)).toBe(true);
    expect(m.courses).toEqual([]);
    expect(m.lastApprovedPeriodEnd).toBeNull();
  });

  it("a teacher reads only their own rates, read-only; another teacher's profile is refused (403)", async () => {
    const c = ctx("teacher");
    const r = await inRollback(c, async (tx) => ({
      own: await listPayRates({ tx }, c, { teacherId: T1 }),
      ownId: await getOwnTeacherId(tx, c),
      other: await refused(() => listPayRates({ tx }, c, { teacherId: T2 })),
      previewOther: await refused(() => previewPayRate({ tx }, c, { teacherId: T2, branchId: B1, courseId: null, day: "2026-12-01" })),
      createOwn: await refused(() => create(tx, {}, c)),
      previewOwn: await previewPayRate({ tx }, c, { teacherId: T1, branchId: B1, courseId: null, day: "2026-12-01" }),
      draftOwn: await refused(() => previewPayRate({ tx }, c, { teacherId: T1, branchId: B1, courseId: null, day: "2026-12-01", draft: { unit: "per_hour", amountVnd: 1, effectiveFrom: "2026-01-01" } })),
    }));
    const own = okData(r.own);
    expect(r.ownId).toBe(T1);
    expect(own.canEdit).toBe(false);
    expect(own.rates).toHaveLength(2);
    expect(own.rates.every((x) => !x.canEdit && !x.canDelete)).toBe(true);
    expect(own.courses).toEqual([]);
    expect(isForbidden(r.other)).toBe(true);
    expect(isForbidden(r.previewOther)).toBe(true);
    expect(isForbidden(r.createOwn)).toBe(true);
    expect(okData(r.previewOwn).rate?.amountVnd).toBe(250_000);
    expect(isForbidden(r.draftOwn)).toBe(true);
  });

  it("sales and a user with no branch of the teacher get no rates; a teacher of another center is not found", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await as(tx, ctx("sales"));
      const sales = await refused(() => listPayRates({ tx }, ctx("sales"), { teacherId: T3 }));
      const salesPreview = await refused(() => previewPayRate({ tx }, ctx("sales"), { teacherId: T3, branchId: B2, courseId: null, day: "2026-12-01" }));
      // The branch-1 manager meets branch-2 only teacher 3: not visible.
      await as(tx, ctx("branch_manager"));
      const manager = await listPayRates({ tx }, ctx("branch_manager"), { teacherId: T3 });
      const managerBranch = await refused(() => listPayRates({ tx }, ctx("branch_manager"), { teacherId: T1, branchId: B2 }));
      await as(tx, OWNER_B);
      const crossTenant = await listPayRates({ tx }, OWNER_B, { teacherId: T1 });
      return { sales, salesPreview, manager, managerBranch, crossTenant };
    });
    expect(isForbidden(r.sales)).toBe(true);
    expect(isForbidden(r.salesPreview)).toBe(true);
    // Not visible to the branch-1 manager at all: not found, or an empty list: never branch 2's figures.
    if (r.manager.ok) expect(r.manager.data.rates).toEqual([]);
    else expect(r.manager.error.code).toBe("not_found");
    expect(isForbidden(r.managerBranch)).toBe(true);
    expect(errOf(r.crossTenant).code).toBe("not_found");
  });
});

describe("listPayRates: phase, usage flags and order", () => {
  it("marks upcoming, current and superseded per scope and branch, newest first; a locked rate cannot be corrected, a used one not deleted", async () => {
    const r = await inRollback(HR, async (tx) => {
      const seeded = rateOf(T1, B1);
      // Approved while the seeded rate was the one that applied (since 0097 approval refuses a line
      // another rate applies to); the 2026 rates come after.
      await useRate(tx, { id: seeded.id, unit: seeded.unit, amountVnd: seeded.amountVnd }, B1, T1, true);
      const future = okData(await create(tx, { effectiveFrom: "2099-01-01", amountVnd: 400_000 })).createdIds[0];
      const mid = okData(await create(tx, { effectiveFrom: "2026-03-01", amountVnd: 280_000 })).createdIds[0];
      const level = okData(await create(tx, { effectiveFrom: "2026-03-01", level: "Starters", amountVnd: 290_000 })).createdIds[0];
      return { seeded: seeded.id, future, mid, level, screen: okData(await listPayRates({ tx }, HR, { teacherId: T1, branchId: B1 })) };
    });
    const by = Object.fromEntries(r.screen.rates.map((x) => [x.id, x]));
    expect(r.screen.rates.map((x) => x.effectiveFrom)).toEqual(["2099-01-01", "2026-03-01", "2026-03-01", "2020-01-01"]);
    expect(by[r.future]).toMatchObject({ phase: "upcoming", scope: "general", canEdit: true, canDelete: true });
    expect(by[r.mid]).toMatchObject({ phase: "current", scope: "general" });
    expect(by[r.level]).toMatchObject({ phase: "current", scope: "level", level: "Starters" });
    // The seeded 2020 rate is replaced by the 2026 general rate, and an approved statement uses it.
    expect(by[r.seeded]).toMatchObject({ phase: "superseded", inUse: true, locked: true, canEdit: false, canDelete: false });
    expect(r.screen.branches.map((b) => b.id)).toEqual([B1]);
  });
});

describe("createPayRates (AC1, AC5)", () => {
  it("writes one row and one audit entry at the chosen branch; a start day in the past is allowed", async () => {
    const r = await inRollback(HR, async (tx) => {
      const made = okData(await create(tx, { branchIds: [B2], effectiveFrom: "2019-06-01", unit: "per_hour", amountVnd: 123_000 }));
      const [row] = await rows<Record<string, unknown>>(tx, sql`select branch_id, unit, amount_vnd::int as amount_vnd, effective_from::text as effective_from, created_by from pay_rate where id = ${made.createdIds[0]}`);
      return { made, row, entries: await audits(tx, "pay_rate.created") };
    });
    expect(r.made.branchIds).toEqual([B2]);
    expect(r.row).toMatchObject({ branch_id: B2, unit: "per_hour", amount_vnd: 123_000, effective_from: "2019-06-01", created_by: user("hr").id });
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]).toMatchObject({ branch_id: B2, entity_id: r.made.createdIds[0] });
    expect(r.entries[0].metadata).toMatchObject({ teacherId: T1, scope: "general", courseId: null, unit: "per_hour", amountVnd: 123_000, effectiveFrom: "2019-06-01", allBranches: false, branchCount: 1 });
    expect(JSON.stringify(r.entries[0].metadata)).not.toContain("Starters");
  });

  it("\"all\" is the caller's write branches within the teacher's branches (and the branches offering a course): one row and entry each", async () => {
    const r = await inRollback(HR, async (tx) => {
      const everywhere = okData(await create(tx, { branchIds: "all", effectiveFrom: "2027-02-01" }));
      const t2 = okData(await create(tx, { teacherId: T2, branchIds: "all", effectiveFrom: "2027-02-01" }));
      const course = okData(await create(tx, { branchIds: "all", effectiveFrom: "2027-03-01", courseId: COURSE_B1.id }));
      const noBranch = await create(tx, { teacherId: T3, branchIds: "all", effectiveFrom: "2027-03-01", courseId: COURSE_B1.id });
      const entries = await audits(tx, "pay_rate.created");
      await as(tx, ctx("owner"));
      const owner = okData(await create(tx, { branchIds: "all", effectiveFrom: "2027-04-01" }, ctx("owner")));
      return { everywhere, t2, course, noBranch, entries, owner };
    });
    expect(r.everywhere.branchIds.sort()).toEqual([B1, B2].sort());
    expect(r.t2.branchIds).toEqual([B1]);
    expect(r.course.branchIds).toEqual([B1]);
    expect(errOf(r.noBranch).code).toBe("pay_rate.no_branch");
    expect(r.owner.branchIds.sort()).toEqual([B1, B2].sort());
    const allEntries = r.entries.filter((e) => (e.metadata as { allBranches: boolean }).allBranches);
    expect(allEntries).toHaveLength(4);
    expect(r.entries.filter((e) => e.metadata.effectiveFrom === "2027-02-01" && e.metadata.teacherId === T1).every((e) => e.metadata.branchCount === 2)).toBe(true);
  });

  it("refuses with the documented codes: not at the branch, course not offered, unknown level, duplicate, both scopes, bad amount", async () => {
    const r = await inRollback(HR, async (tx) => {
      const first = okData(await create(tx, { level: "Starters" }));
      return {
        first,
        notAtBranch: await create(tx, { teacherId: T2, branchIds: [B2] }),
        courseNotAtBranch: await create(tx, { branchIds: [B2], courseId: COURSE_B1.id }),
        unknownLevel: await create(tx, { level: "Không có cấp độ này" }),
        duplicate: await create(tx, { level: "Starters" }),
        sameDayOtherScope: await create(tx, { level: null }),
        both: await create(tx, { level: "Starters", courseId: STARTERS.id }),
        zero: await create(tx, { amountVnd: 0 }),
        fraction: await create(tx, { amountVnd: 1.5 }),
        huge: await create(tx, { amountVnd: 1_000_000_000_000 }),
        badDay: await create(tx, { effectiveFrom: "2027-02-30" }),
        noBranches: await create(tx, { branchIds: [] }),
        unknownTeacher: await create(tx, { teacherId: "00000000-0000-4000-8000-000000000999" }),
        stored: await countRates(tx),
      };
    });
    expect(errOf(r.notAtBranch).code).toBe("pay_rate.teacher_not_at_branch");
    expect(errOf(r.courseNotAtBranch).code).toBe("pay_rate.course_not_at_branch");
    expect(errOf(r.unknownLevel)).toMatchObject({ code: "validation.invalid", fields: { level: "pay_rate.unknown_level" } });
    expect(errOf(r.duplicate).code).toBe("pay_rate.duplicate");
    expect(r.sameDayOtherScope.ok).toBe(true);
    expect(errOf(r.both).fields).toHaveProperty("level");
    for (const bad of [r.zero, r.fraction, r.huge, r.badDay, r.noBranches]) expect(errOf(bad).code).toBe("validation.invalid");
    expect(errOf(r.unknownTeacher).code).toBe("not_found");
    expect(r.stored).toBe(A.records.pay.rates.length + 2);
  });

  it("refuses the branch manager, a teacher, sales and a branch the caller does not hold (403); the accountant and owner may write", async () => {
    const r = await inRollback(HR, async (tx) => {
      const out: Record<string, unknown> = {};
      for (const role of ["branch_manager", "teacher", "sales"] as const) {
        await as(tx, ctx(role));
        out[role] = await refused(() => create(tx, { branchIds: [B1] }, ctx(role)));
      }
      await as(tx, ctx("branch_manager"));
      // A user who writes only branch 1 (the accountant narrowed to it) cannot write branch 2.
      const narrow: Ctx = { ...ctx("accountant"), branchIds: [B1] };
      await as(tx, narrow);
      out.narrowB2 = await refused(() => create(tx, { branchIds: [B2] }, narrow));
      out.narrowAll = okData(await create(tx, { branchIds: "all" }, narrow));
      await as(tx, ctx("accountant"));
      out.accountant = (await create(tx, { branchIds: [B2], effectiveFrom: "2027-05-01" }, ctx("accountant"))).ok;
      await as(tx, ctx("owner"));
      out.owner = (await create(tx, { branchIds: [B2], effectiveFrom: "2027-06-01" }, ctx("owner"))).ok;
      out.after = await countRates(tx);
      return out;
    });
    for (const k of ["branch_manager", "teacher", "sales", "narrowB2"]) expect(isForbidden(r[k]), k).toBe(true);
    expect((r.narrowAll as { branchIds: string[] }).branchIds).toEqual([B1]);
    expect(r.accountant).toBe(true);
    expect(r.owner).toBe(true);
    expect(r.after).toBe(A.records.pay.rates.length + 3);
  });
});

describe("updatePayRate (AC3, AC5)", () => {
  it("corrects unit, amount and start day with the version and audits before and after; a stale version is refused", async () => {
    const r = await inRollback(HR, async (tx) => {
      const seeded = rateOf(T1, B1);
      const [row] = await rows<{ version: number }>(tx, sql`select version from pay_rate where id = ${seeded.id}`);
      const body = { rateId: seeded.id, version: row.version, unit: "per_hour", amountVnd: 260_000, effectiveFrom: "2020-02-01" };
      const done = okData(await updatePayRate({ tx }, HR, body));
      const stale = await updatePayRate({ tx }, HR, body);
      const same = okData(await updatePayRate({ tx }, HR, { ...body, version: done.version }));
      return { seeded, done, stale, same, version: row.version, entries: await audits(tx, "pay_rate.changed"), stored: (await rows<Record<string, unknown>>(tx, sql`select unit, amount_vnd::int as a, effective_from::text as d, version from pay_rate where id = ${seeded.id}`))[0] };
    });
    expect(r.done.version).toBe(r.version + 1);
    expect(r.same.version).toBe(r.done.version);
    expect(errOf(r.stale).code).toBe("conflict.stale");
    expect(r.stored).toMatchObject({ unit: "per_hour", a: 260_000, d: "2020-02-01", version: r.version + 1 });
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0].metadata).toMatchObject({ teacherId: T1, scope: "general", previousUnit: "per_session", unit: "per_hour", previousAmountVnd: 250_000, amountVnd: 260_000, previousEffectiveFrom: "2020-01-01", effectiveFrom: "2020-02-01" });
  });

  it("a rate an approved statement uses is locked (409 pay_rate.locked); one only a draft uses may be corrected", async () => {
    const r = await inRollback(HR, async (tx) => {
      const used = rateOf(T1, B1);
      await useRate(tx, used, B1, T1, true);
      const [u] = await rows<{ version: number }>(tx, sql`select version from pay_rate where id = ${used.id}`);
      const locked = await updatePayRate({ tx }, HR, { rateId: used.id, version: u.version, unit: used.unit, amountVnd: 1, effectiveFrom: used.effectiveFrom });
      const t2 = rateOf(T1, B2);
      await useRate(tx, t2, B2, T1, false);
      const draft = await updatePayRate({ tx }, HR, { rateId: t2.id, version: await versionOf(tx, t2.id), unit: t2.unit, amountVnd: 190_000, effectiveFrom: t2.effectiveFrom });
      return { locked, draft };
    });
    expect(errOf(r.locked).code).toBe("pay_rate.locked");
    expect(r.draft.ok).toBe(true);
  });

  it("a duplicate day is 409; the manager, a teacher and sales get 403; another center's or an unknown rate is not found", async () => {
    const r = await inRollback(HR, async (tx) => {
      const a = okData(await create(tx, { effectiveFrom: "2027-01-01" })).createdIds[0];
      const b = okData(await create(tx, { effectiveFrom: "2027-02-01" })).createdIds[0];
      const v = await versionOf(tx, a);
      const body = (rateId: string, effectiveFrom: string) => ({ rateId, version: v, unit: "per_session", amountVnd: 300_000, effectiveFrom });
      const duplicate = await updatePayRate({ tx }, HR, body(b, "2027-01-01"));
      const out: Record<string, unknown> = { duplicate };
      for (const role of ["branch_manager", "teacher", "sales"] as const) {
        await as(tx, ctx(role));
        out[role] = await refused(() => updatePayRate({ tx }, ctx(role), body(a, "2027-03-01")));
      }
      await as(tx, OWNER_B);
      out.crossTenant = await updatePayRate({ tx }, OWNER_B, body(a, "2027-03-01"));
      await as(tx, HR);
      out.unknown = await updatePayRate({ tx }, HR, body("00000000-0000-4000-8000-000000000999", "2027-03-01"));
      return out;
    });
    expect(errOf(r.duplicate as never).code).toBe("pay_rate.duplicate");
    for (const k of ["branch_manager", "teacher", "sales"]) expect(isForbidden(r[k]), k).toBe(true);
    expect(errOf(r.crossTenant as never).code).toBe("not_found");
    expect(errOf(r.unknown as never).code).toBe("not_found");
  });
});

describe("deletePayRate (AC5)", () => {
  it("deletes an unused rate with its version and audits what it was; stale, used and unauthorised are refused", async () => {
    const r = await inRollback(HR, async (tx) => {
      const made = okData(await create(tx, { effectiveFrom: "2027-07-01", level: "B1", unit: "per_hour", amountVnd: 150_000 })).createdIds[0];
      const v = await versionOf(tx, made);
      const stale = await deletePayRate({ tx }, HR, { rateId: made, version: v + 5 });
      await as(tx, ctx("branch_manager"));
      const manager = await refused(() => deletePayRate({ tx }, ctx("branch_manager"), { rateId: made, version: v }));
      await as(tx, HR);
      const done = await deletePayRate({ tx }, HR, { rateId: made, version: v });
      const again = await deletePayRate({ tx }, HR, { rateId: made, version: v });
      const used = rateOf(T1, B2);
      await useRate(tx, used, B2, T1, false);
      const inUse = await deletePayRate({ tx }, HR, { rateId: used.id, version: await versionOf(tx, used.id) });
      return { stale, manager, done, again, inUse, left: await countRates(tx), entries: await audits(tx, "pay_rate.deleted") };
    });
    expect(errOf(r.stale).code).toBe("conflict.stale");
    expect(isForbidden(r.manager)).toBe(true);
    expect(r.done.ok).toBe(true);
    expect(errOf(r.again).code).toBe("not_found");
    expect(errOf(r.inUse).code).toBe("pay_rate.in_use");
    expect(r.left).toBe(A.records.pay.rates.length);
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0].metadata).toMatchObject({ teacherId: T1, scope: "level", courseId: null, unit: "per_hour", amountVnd: 150_000, effectiveFrom: "2027-07-01" });
  });
});

describe("previewPayRate (AC2)", () => {
  const at = (tx: Tx, c: Ctx, extra: Record<string, unknown>) => previewPayRate({ tx }, c, { teacherId: T1, branchId: B1, courseId: STARTERS.id, day: "2026-12-01", ...extra });

  it("shows the rate the pay build would use: course, then level, then general; none before the first rate", async () => {
    const r = await inRollback(HR, async (tx) => {
      const general = await at(tx, HR, {});
      const before = await at(tx, HR, { day: "2019-12-31" });
      okData(await create(tx, { level: "Starters", amountVnd: 280_000, effectiveFrom: "2026-06-01" }));
      const level = await at(tx, HR, {});
      const levelNoCourse = await at(tx, HR, { courseId: null });
      okData(await create(tx, { courseId: STARTERS.id, unit: "per_hour", amountVnd: 400_000, effectiveFrom: "2026-09-01" }));
      const course = await at(tx, HR, {});
      await as(tx, ctx("branch_manager"));
      const manager = await at(tx, ctx("branch_manager"), {});
      return { general, before, level, levelNoCourse, course, manager };
    });
    expect(okData(r.general).rate).toMatchObject({ amountVnd: 250_000, scope: "general", unit: "per_session" });
    expect(okData(r.before).rate).toBeNull();
    expect(okData(r.level).rate).toMatchObject({ amountVnd: 280_000, scope: "level", level: "Starters" });
    expect(okData(r.levelNoCourse).rate).toMatchObject({ amountVnd: 250_000, scope: "general" });
    expect(okData(r.course).rate).toMatchObject({ amountVnd: 400_000, scope: "course", unit: "per_hour", courseId: STARTERS.id });
    expect(okData(r.manager).rate).toMatchObject({ scope: "course" });
  });

  it("a draft is picked with the stored rates and rolled back: no row, no audit entry; only writers may preview one", async () => {
    const r = await inRollback(HR, async (tx) => {
      const before = await countRates(tx);
      const draft = await at(tx, HR, { draft: { unit: "per_hour", amountVnd: 500_000, effectiveFrom: "2026-11-01", courseId: STARTERS.id } });
      const overridden = await at(tx, HR, { draft: { unit: "per_hour", amountVnd: 500_000, effectiveFrom: "2026-11-01", courseId: STARTERS.id }, day: "2026-10-31" });
      const invalid = await at(tx, HR, { draft: { unit: "per_hour", amountVnd: 0, effectiveFrom: "2026-11-01" } });
      const notAtBranch = await at(tx, HR, { teacherId: T2, branchId: B2, draft: { unit: "per_hour", amountVnd: 5, effectiveFrom: "2026-11-01" } });
      await as(tx, ctx("branch_manager"));
      const manager = await refused(() => at(tx, ctx("branch_manager"), { draft: { unit: "per_hour", amountVnd: 1, effectiveFrom: "2026-11-01" } }));
      await as(tx, HR);
      return { before, after: await countRates(tx), draft, overridden, invalid, notAtBranch, manager, entries: await audits(tx, "pay_rate.created") };
    });
    expect(okData(r.draft)).toMatchObject({ draft: true, rate: { amountVnd: 500_000, unit: "per_hour", scope: "course" } });
    // The draft starts after the sample day: the stored general rate still applies.
    expect(okData(r.overridden)).toMatchObject({ draft: false, rate: { amountVnd: 250_000 } });
    expect(errOf(r.invalid as never).code).toBe("validation.invalid");
    expect(errOf(r.notAtBranch as never).code).toBe("pay_rate.teacher_not_at_branch");
    expect(isForbidden(r.manager)).toBe(true);
    expect(r.after).toBe(r.before);
    expect(r.entries).toEqual([]);
  });
});

describe("error mapping (architecture.md, contract for the builder)", () => {
  const refuse = () => new ForbiddenError({ ctx: ctx("hr"), action: "write", resource: "teacher_pay", reason: "role" });
  const code = (e: unknown) => {
    const m = mapPayRateError(e, refuse);
    return m && !m.ok ? m.error.code : m;
  };
  it("maps each database refusal to its code", () => {
    expect(code({ code: "23505", constraint_name: "pay_rate_tenant_teacher_branch_scope_key" })).toBe("pay_rate.duplicate");
    expect(code({ code: "23514", constraint_name: "pay_rate_teacher_branch" })).toBe("pay_rate.teacher_not_at_branch");
    expect(code({ code: "23514", constraint_name: "pay_rate_locked" })).toBe("pay_rate.locked");
    expect(code({ code: "23503", constraint_name: "pay_statement_line_pay_rate_fk" })).toBe("pay_rate.in_use");
    expect(code({ code: "23514", constraint_name: "pay_rate_immutable" })).toBe("pay_rate.immutable");
    expect(code({ code: "23514", constraint_name: "pay_rate_amount_check" })).toBe("validation.invalid");
    expect(code({ cause: { code: "23505" } })).toBe("pay_rate.duplicate");
    expect(code({ code: "XX000" })).toBeNull();
    expect(() => mapPayRateError({ code: "42501" }, refuse)).toThrow(ForbiddenError);
  });
});

describe("listPayTeachers (issue #306)", () => {
  const scopeOf = (c: Ctx) => c.branchIds;
  const list = (c: Ctx, branchIds = scopeOf(c)) => inRollback(c, (tx) => listPayTeachers({ tx }, c, branchIds));
  const ids = (r: { id: string }[]) => r.map((x) => x.id);

  it("gives the accountant the teachers of their branches, with names only", async () => {
    const acc = ctx("accountant");
    const r = await list(acc);
    expect(ids(r)).toEqual(expect.arrayContaining(A.records.schedule.teachers.filter((t) => t.id !== T3 || acc.branchIds.includes(B2)).map((t) => t.id)));
    for (const row of r) expect(Object.keys(row).sort()).toEqual(["branchNames", "fullName", "id"]);
  });

  it("limits an accountant who holds only branch 1 to branch-1 teachers (teacher 3, branch 2 only, is absent)", async () => {
    const narrow: Ctx = { ...ctx("accountant"), branchIds: [B1] };
    const r = await list(narrow);
    expect(ids(r)).toContain(T1);
    expect(ids(r)).not.toContain(T3);
  });

  it("limits a branch manager to teachers at their own branches", async () => {
    const bm = ctx("branch_manager");
    const r = await list(bm);
    // Teacher 3 teaches only at branch 2: hidden from the branch-1 manager.
    expect(bm.branchIds).toEqual([B1]);
    expect(ids(r)).toContain(T1);
    expect(ids(r)).toContain(T2);
    expect(ids(r)).not.toContain(T3);
  });

  it("names only the branches the caller reads pay at", async () => {
    const bm = ctx("branch_manager");
    const r = await list(bm);
    const t1 = r.find((x) => x.id === T1)!;
    expect(t1.branchNames).toHaveLength(1);
  });

  it("refuses sales and teachers before looking anything up", async () => {
    await expect(list(ctx("sales"))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(list(ctx("teacher"))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("returns nothing for branches outside the caller's pay branches and never crosses tenants", async () => {
    const bm = ctx("branch_manager");
    expect(await list(bm, [B2])).toEqual([]);
    const ownerB = await inRollback(OWNER_B, (tx) => listPayTeachers({ tx }, OWNER_B, OWNER_B.branchIds));
    expect(ids(ownerB)).not.toContain(T1);
  });
});
