// Owner overview, parents section (issue #514, migration 0193), as the APP role with fake data; every case is rolled back.
// * getZaloLinkCoverage / app_zalo_linked_students: any linked parent counts the child; unfollowed and other students do not; a parent
//   with children at two branches counts each child at its own branch; branch and tenant isolation; roles; no Zalo id comes back.
// * listPortalSignIns: as many rows as the figure, one per login, children of the chosen branches only, no phone; pages; the audit entry.
// * Rollback of 0193.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { buildComparisonFile, comparisonOf, getComparisonFlows } from "@/features/owner-overview/compare-service";
import { getOverviewParents } from "@/features/owner-overview/teaching-service";
import { getPortalSignInMonths, listPortalSignIns, recordPortalSignInListView } from "@/features/portal-home/sign-in-months";
import { getConsentCoverageMonths, getZaloLinkCoverage } from "@/features/student-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { getGuardianZaloStatus } from "@/lib/messaging/zalo-link/links";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0193, ROLLBACK_0193 } from "./rollback-0193";

// The flag, as the two callers of getZaloLinkCoverage read it (FEATURE_ZALO_LINKING).
const flag = vi.hoisted(() => ({ zalo: false }));
vi.mock("@/features/owner-overview/flag", () => ({ zaloFigureEnabled: () => flag.zalo }));

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const [B1, B2] = A.branches.map((b) => b.id);
const staff = (role: StaffRole, branchIds?: string[], t: SeedTenant = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: t.users.find((u) => u.role === role)!.id,
  role,
  branchIds: branchIds ?? t.branches.map((b) => b.id),
});
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const OWNER = staff("owner");
const MANAGER1 = staff("branch_manager", [B1]);
const BOTH = { branchIds: [B1, B2] };
const FEB = "2026-02";

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function scenario(fn: (tx: Tx) => Promise<void>, db: Db = app.db): Promise<void> {
  await db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
}
async function as<T>(tx: Tx, ctx: RequestContext, fn: () => Promise<T>): Promise<T> {
  await setRequestContext(tx, ctx);
  return fn();
}
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

const phone = () => `0000${randomInt(100_000, 999_999)}`;
/** A student with an open enrolment at the branch (and at `also`). */
const student = (tx: Tx, branchId: string, o: { t?: SeedTenant; also?: string; name?: string } = {}) => {
  const t = o.t ?? A;
  return as(tx, staff("owner", undefined, t), async () => {
    const id = randomUUID();
    const course = t.records.courses.find((c) => c.billingUnit === "sessions" && [branchId, o.also ?? branchId].every((b) => c.branchIds.includes(b)))!;
    await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name) values (${id}, ${t.id}, ${branchId}, ${`T188-${id.slice(0, 8)}`}, 'enrolled', ${o.name ?? "Học viên (FAKE)"})`);
    await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status) values (${t.id}, ${branchId}, ${id}, ${course.id}, '2026-01-01', 10, 'active')`);
    return id;
  });
};
const parent = (tx: Tx, children: string[], t: SeedTenant = A) =>
  as(tx, staff("owner", undefined, t), async () => {
    const id = randomUUID();
    await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${id}, ${t.id}, 'Phụ huynh (FAKE)', ${phone()})`);
    for (const s of children) await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${t.id}, ${s}, ${id}, 'mother')`);
    return id;
  });
const link = (tx: Tx, guardianId: string, o: { t?: SeedTenant; unfollowed?: boolean } = {}) =>
  as(tx, system(o.t), async () => {
    const zaloId = `fake-${randomUUID()}`;
    await tx.execute(sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source) values (${(o.t ?? A).id}, 'zalo', ${zaloId}, ${guardianId}, 'simulator')`);
    if (o.unfollowed) await tx.execute(sql`update guardian_channel_link set unfollowed_at = now(), follow_event_at = now() where external_user_id = ${zaloId}`);
    return zaloId;
  });
const coverage = (tx: Tx, ctx: StaffContext, branchIds: string[]) => as(tx, ctx, () => getZaloLinkCoverage(tx, ctx, { branchIds }));
const linkedIds = (tx: Tx, ctx: RequestContext) => as(tx, ctx, async () => (await rows<{ id: string }>(tx, sql`select student_id as id from app_zalo_linked_students()`)).map((r) => r.id));
const at = (r: Awaited<ReturnType<typeof getZaloLinkCoverage>>, branchId: string) => r.cells.find((c) => c.branchId === branchId)!;

describe("families linked to Zalo", () => {
  it("counts a child once when any parent is linked and has not unfollowed, and the active students of the running month", () =>
    scenario(async (tx) => {
      const before = await coverage(tx, OWNER, [B1, B2]);
      const [one, two, gone, none] = [await student(tx, B1), await student(tx, B1), await student(tx, B1), await student(tx, B1)];
      await parent(tx, [one]);
      await link(tx, await parent(tx, [one])); // the second parent only
      for (const g of [await parent(tx, [two]), await parent(tx, [two])]) await link(tx, g);
      const again = await parent(tx, [gone]);
      await link(tx, again, { unfollowed: true });
      await parent(tx, [none]);
      const after = await coverage(tx, OWNER, [B1, B2]);
      expect(at(after, B1).active - at(before, B1).active).toBe(4);
      expect(at(after, B1).zaloLinked - at(before, B1).zaloLinked).toBe(2);
      expect(at(after, B2)).toEqual(at(before, B2));
      expect(after.combined.zaloLinked - before.combined.zaloLinked).toBe(2);
      // The same denominator as "consent recorded" for the running month.
      const consent = await as(tx, OWNER, () => getConsentCoverageMonths(tx, OWNER, { ...BOTH, from: after.month, to: after.month }));
      expect(after.combined.active).toBe(consent.combined[0].active);
      for (const c of consent.cells) expect(at(after, c.branchId).active).toBe(c.active);
      // A second Zalo account of the parent that still follows makes the family linked, as on the profile.
      await link(tx, again);
      expect((await coverage(tx, OWNER, [B1])).combined.zaloLinked - at(after, B1).zaloLinked).toBe(1);
      for (const s of [one, two, gone, none]) {
        const states = await as(tx, OWNER, () => getGuardianZaloStatus(tx, s));
        expect((await linkedIds(tx, OWNER)).includes(s)).toBe(states.some((x) => x.state === "linked"));
      }
    }));

  it("a parent with children at two branches counts each child at its own branch; a manager sees only their branch", () =>
    scenario(async (tx) => {
      const before = await coverage(tx, OWNER, [B1, B2]);
      const beforeManager = await coverage(tx, MANAGER1, [B1]);
      const [here, there] = [await student(tx, B1), await student(tx, B2)];
      await link(tx, await parent(tx, [here, there]));
      const after = await coverage(tx, OWNER, [B1, B2]);
      for (const b of [B1, B2]) expect(at(after, b).zaloLinked - at(before, b).zaloLinked).toBe(1);
      expect(after.combined.zaloLinked - before.combined.zaloLinked).toBe(2);
      const manager = await coverage(tx, MANAGER1, [B1]);
      expect(manager.cells.map((c) => c.branchId)).toEqual([B1]);
      expect(manager.combined.zaloLinked - beforeManager.combined.zaloLinked).toBe(1);
      const seen = await linkedIds(tx, MANAGER1);
      expect(seen).toContain(here);
      expect(seen).not.toContain(there);
    }));

  it("never counts another center's links, and returns student ids only", () =>
    scenario(async (tx) => {
      const other = await student(tx, B.branches[0].id, { t: B });
      const zaloId = await link(tx, await parent(tx, [other], B), { t: B });
      expect(await linkedIds(tx, staff("owner", undefined, B))).toContain(other);
      expect(await linkedIds(tx, OWNER)).not.toContain(other);
      await setRequestContext(tx, staff("owner", undefined, B));
      const raw = await rows<Record<string, unknown>>(tx, sql`select * from app_zalo_linked_students()`);
      expect(Object.keys(raw[0])).toEqual(["student_id"]);
      expect(JSON.stringify(raw)).not.toContain(zaloId);
      // The table itself stays closed to every staff role, the owner included.
      expect(await rows(tx, sql`select 1 from guardian_channel_link`)).toEqual([]);
    }));

  it("refuses HR, teachers, the portal and jobs in the database, and other branches in the service", () =>
    scenario(async (tx) => {
      for (const ctx of [staff("hr"), staff("teacher"), anonymousContext(A.id), system()]) {
        await setRequestContext(tx, ctx);
        await expect(tx.transaction((sp) => sp.execute(sql`select * from app_zalo_linked_students()`))).rejects.toMatchObject({ cause: { code: "42501" } });
      }
      for (const role of ["owner", "branch_manager", "accountant"] as const) expect((await coverage(tx, staff(role, [B1]), [B1])).cells).toHaveLength(1);
      for (const role of ["hr", "teacher"] as const) await expect(getZaloLinkCoverage(tx, staff(role), { branchIds: [] })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getZaloLinkCoverage(tx, MANAGER1, BOTH)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getZaloLinkCoverage(tx, OWNER, { branchIds: [B.branches[0].id] })).rejects.toBeInstanceOf(ForbiddenError);
    }));
});

describe("FEATURE_ZALO_LINKING in the two readers", () => {
  it("reads nothing and offers no figure while off, and reads it for the page and the comparison when on", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, OWNER);
      const q = { ...BOTH, month: FEB };
      for (const on of [false, true]) {
        flag.zalo = on;
        const parents = await getOverviewParents(tx, OWNER, q);
        const flows = await getComparisonFlows(tx, OWNER, q);
        expect(parents.zalo !== null).toBe(on);
        expect(flows.parents.zalo !== null).toBe(on);
        const rows = comparisonOf(flows, { month: FEB, currentMonth: FEB }).rows;
        expect("zaloLinked" in rows[0].values).toBe(on);
        const seen: string[] = [];
        const labels = { sheet: () => "S", title: () => "T", first: () => "F", noLevel: "N", best: "B", worst: "W", figure: (k: string) => (seen.push(k), k) };
        await buildComparisonFile(tx, OWNER, { ...q, sort: "earnedVnd", dir: "desc" }, labels);
        expect(seen.includes("zaloLinked")).toBe(on);
      }
      flag.zalo = false;
    }));
});

describe("the portal sign-in list", () => {
  /** A parent's login for these children, with sign-ins at these times. */
  const login = async (tx: Tx, children: string[], times: string[], action = "portal.sign_in") => {
    const g = await parent(tx, children);
    return as(tx, OWNER, async () => {
      const id = randomUUID();
      await tx.execute(sql`insert into portal_account (id, tenant_id, kind, guardian_id, phone) values (${id}, ${A.id}, 'guardian', ${g}, ${phone()})`);
      for (const s of children) await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${id}, ${s})`);
      for (const t of times) await tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, occurred_at) values (${A.id}, 'anonymous', ${action}, 'portal_account', ${id}, ${t}::timestamptz)`);
      return { id, guardianId: g };
    });
  };
  const list = (tx: Tx, ctx: StaffContext, branchIds: string[], page?: number, size?: number) => as(tx, ctx, () => listPortalSignIns(tx, ctx, { branchIds, month: FEB, page }, size));

  it("has one row per login of the figure, with its count and last sign-in of that month in the center's time zone", () =>
    scenario(async (tx) => {
      const [s1, s2] = [await student(tx, B1, { name: "An (FAKE)" }), await student(tx, B2, { name: "Bình (FAKE)" })];
      const both = await login(tx, [s1, s2], ["2026-01-31T18:00:00Z", "2026-02-10T03:00:00Z", "2026-03-02T03:00:00Z"]);
      const link1 = await login(tx, [s1], ["2026-02-28T16:00:00Z"], "portal.link_sign_in");
      const failed = await login(tx, [s1], ["2026-02-11T03:00:00Z"], "portal.sign_in_failed");
      const outside = await login(tx, [s1], ["2026-02-28T18:00:00Z"]); // 01:00 on 1 March
      for (const branchIds of [[B1, B2], [B1], [B2]]) {
        const l = await list(tx, OWNER, branchIds);
        const f = await as(tx, OWNER, () => getPortalSignInMonths(tx, OWNER, { branchIds, from: FEB, to: FEB }));
        expect(l.total).toBe(f.combined[0].accounts);
        expect(l.items.reduce((n, i) => n + i.signIns, 0)).toBe(f.combined[0].signIns);
      }
      const l = await list(tx, OWNER, [B1, B2]);
      const ids = l.items.map((i) => i.accountId);
      expect(ids.indexOf(link1.id)).toBeLessThan(ids.indexOf(both.id));
      for (const x of [failed, outside]) expect(ids).not.toContain(x.id);
      expect(l.items.find((i) => i.accountId === both.id)).toEqual({
        accountId: both.id,
        holder: { kind: "guardian", fullName: "Phụ huynh (FAKE)" },
        students: [expect.objectContaining({ studentId: s1, branchId: B1 }), expect.objectContaining({ studentId: s2, branchId: B2 })],
        signIns: 2,
        lastSignInAt: "2026-02-10T03:00:00.000Z",
      });
      // No phone of the login, also not masked.
      expect(Object.keys(l.items[0]).sort()).toEqual(["accountId", "holder", "lastSignInAt", "signIns", "students"]);
    }));

  it("names only children of the branches asked for, to the owner and to a manager of one branch", () =>
    scenario(async (tx) => {
      const [here, there, only2] = [await student(tx, B1), await student(tx, B2), await student(tx, B2)];
      const both = await login(tx, [here, there], ["2026-02-10T03:00:00Z"]);
      const elsewhere = await login(tx, [only2], ["2026-02-10T03:00:00Z"]);
      for (const ctx of [OWNER, MANAGER1, staff("accountant", [B1])]) {
        const l = await list(tx, ctx, [B1]);
        expect(l.items.find((i) => i.accountId === both.id)!.students.map((s) => s.studentId)).toEqual([here]);
        expect(l.items.some((i) => i.accountId === elsewhere.id)).toBe(false);
      }
    }));

  it("keeps a login whose parent the caller can no longer read, without a name", () =>
    scenario(async (tx) => {
      const [s, elsewhere] = [await student(tx, B1), await student(tx, B2)];
      const x = await login(tx, [s], ["2026-02-10T03:00:00Z"]);
      // The parent now belongs to a child at branch 2 only; the login still names the child at branch 1.
      await as(tx, OWNER, () => tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${elsewhere}, ${x.guardianId}, 'mother')`));
      await as(tx, OWNER, () => tx.execute(sql`delete from student_guardian where guardian_id = ${x.guardianId} and student_id = ${s}`));
      const l = await list(tx, MANAGER1, [B1]);
      expect(l.items.find((i) => i.accountId === x.id)).toMatchObject({ holder: null, students: [{ studentId: s }] });
    }));

  it("pages without gaps or repeats, and answers a page past the end with the last one", () =>
    scenario(async (tx) => {
      const s = await student(tx, B1);
      for (let i = 0; i < 5; i++) await login(tx, [s], ["2026-02-10T03:00:00Z"]); // the same moment: the id decides
      const all = await list(tx, OWNER, [B1]);
      const pages = Math.ceil(all.total / 2);
      const seen: string[] = [];
      for (let p = 1; p <= pages; p++) seen.push(...(await list(tx, OWNER, [B1], p, 2)).items.map((i) => i.accountId));
      expect(seen).toEqual(all.items.map((i) => i.accountId));
      const past = await list(tx, OWNER, [B1], 999, 2);
      expect(past.page).toBe(pages);
      expect(past.items.length).toBeGreaterThan(0);
    }));

  it("refuses HR, teachers and other branches, and shows nothing of another center", () =>
    scenario(async (tx) => {
      const x = await login(tx, [await student(tx, B1)], ["2026-02-10T03:00:00Z"]);
      for (const role of ["hr", "teacher"] as const) await expect(listPortalSignIns(tx, staff(role), { branchIds: [], month: FEB })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listPortalSignIns(tx, MANAGER1, { branchIds: [B2], month: FEB })).rejects.toBeInstanceOf(ForbiddenError);
      const other = staff("owner", undefined, B);
      expect((await list(tx, other, other.branchIds)).items.some((i) => i.accountId === x.id)).toBe(false);
    }));

  it("writes one audit entry per load: the row count and which list, no names", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, MANAGER1);
      await recordPortalSignInListView(tx, MANAGER1, [B1], 7);
      const [e] = await rows(tx, sql`select action, entity_type, entity_id, branch_id, data from audit_log order by id desc limit 1`);
      expect(e).toEqual({ action: "student.list_viewed", entity_type: "branch", entity_id: B1, branch_id: B1, data: { rows: 7, searched: false, list: "portal_sign_ins" } });
    }));
});

describe("rollback of 0193", () => {
  it("drops the function and brings it back, executable by the app role only", () =>
    scenario(async (tx) => {
      const state = () =>
        rows(tx, sql`select has_function_privilege('iem_app', oid, 'execute') as app, exists (select 1 from aclexplode(proacl) where grantee = 0) as public, prosecdef as definer
                       from pg_proc where proname = 'app_zalo_linked_students'`);
      const before = await state();
      expect(before).toEqual([{ app: true, public: false, definer: true }]);
      await tx.execute(sql.raw(ROLLBACK_0193));
      expect(await state()).toEqual([]);
      await tx.execute(sql.raw(REAPPLY_0193));
      expect(await state()).toEqual(before);
    }, owner.db));
});
