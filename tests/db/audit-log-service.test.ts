// The audit log viewer service (issue #180) against the database, as the APP role: only the owner
// reads it (403 from the service before any query for every other role), newest first, filters
// (user, action, local-day range, branch), keyset paging, platform and system actors, and the
// `audit_log.viewed` entry with the filters used. Every case runs in one transaction that is
// rolled back, so no entry stays; the one platform entry is a fixture, removed at the end.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { defaultRange } from "@/features/audit-log/params";
import { listAuditLog, listAuditUsers } from "@/features/audit-log/service";
import type { AuditLogFilters } from "@/features/audit-log/types";
import { writeAudit } from "@/lib/audit";
import { isForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userOf = (role: StaffRole) => A.users.find((x) => x.role === role)!;
function staff(role: StaffRole): PermissionContext & RequestContext {
  const u = userOf(role);
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
}

/**
 * Replaces the platform support entry: no login may insert one (0185, ADR 0027), so the owner role writes it
 * with forced row security lifted for that transaction. A minute ahead, so it is newer than the cases' entries.
 */
async function platformEntry(insert: boolean) {
  const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  try {
    await pg.begin(async (q) => {
      await q`alter table audit_log no force row level security`;
      await q`delete from audit_log where tenant_id = ${A.id} and entity_id = 'c1800002'`;
      if (insert) {
        await q`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id, occurred_at)
                values (${A.id}, ${B1}, 'platform', 'room.updated', 'room', 'c1800002', now() + interval '1 minute')`;
      }
      await q`alter table audit_log force row level security`;
    });
  } finally {
    await pg.end({ timeout: 5 });
  }
}

let app: { db: Db; close: () => Promise<void> };
beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  await platformEntry(true);
});
afterAll(async () => {
  await platformEntry(false);
  await app?.close();
});

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

const TODAY = new Date().toISOString().slice(0, 10);
const FILTERS = (over: Partial<AuditLogFilters> = {}): AuditLogFilters => ({
  ...defaultRange(TODAY),
  to: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10),
  userId: null,
  action: null,
  branchId: null,
  ...over,
});

/** A fake entry: the owner changes a fee (tuition). platformEntry() is the newer one: a room at branch 1. */
async function seedEntries(tx: Tx, as: (c: RequestContext) => Promise<void>) {
  await as(staff("owner"));
  await writeAudit(tx, { action: "course.fee_changed", entityType: "course", entityId: "c1800001", branchId: null, metadata: { oldFeeVnd: 1_000_000, newFeeVnd: 1_200_000 } });
}

describe("audit log viewer service", () => {
  it("refuses every role but the owner before any query, and writes nothing", async () => {
    await scenario(async (tx, as) => {
      for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        await expect(listAuditLog(staff(role), FILTERS(), null, 10, { tx })).rejects.toSatisfy(isForbiddenError);
        await expect(listAuditUsers(staff(role), { tx })).rejects.toSatisfy(isForbiddenError);
      }
      await as(staff("owner"));
      const n = (await tx.execute(sql`select count(*)::int as n from audit_log where action = 'audit_log.viewed'`)) as unknown as { n: number }[];
      expect(n[0].n).toBe(0);
    });
  });

  it("lists newest first with actors, branch and old and new values", async () => {
    await scenario(async (tx, as) => {
      await seedEntries(tx, as);
      const page = await listAuditLog(staff("owner"), FILTERS(), null, 10, { tx });
      const room = page.rows.find((r) => r.entityId === "c1800002")!;
      const fee = page.rows.find((r) => r.entityId === "c1800001")!;
      expect(page.rows.indexOf(room)).toBeLessThan(page.rows.indexOf(fee));
      expect(room.actor).toEqual({ type: "platform" });
      expect(room.branchId).toBe(B1);
      expect(room.branchName).toBe(A.branches[0].name);
      expect(fee.actor).toMatchObject({ type: "user", userId: userOf("owner").id, name: userOf("owner").fullName });
      expect(fee.changes).toEqual([{ field: "feeVnd", before: 1_000_000, after: 1_200_000, kind: "money" }]);
      expect(fee.masked).toBe(false);
    });
  });

  it("filters by action, user, branch and local-day range", async () => {
    await scenario(async (tx, as) => {
      await seedEntries(tx, as);
      const ids = async (f: AuditLogFilters) => (await listAuditLog(staff("owner"), f, null, 100, { tx })).rows.map((r) => r.entityId);
      expect(await ids(FILTERS({ action: "room.updated" }))).toContain("c1800002");
      expect(await ids(FILTERS({ action: "room.updated" }))).not.toContain("c1800001");
      expect(await ids(FILTERS({ userId: userOf("owner").id, action: "room.updated" }))).not.toContain("c1800002");
      expect(await ids(FILTERS({ userId: userOf("owner").id, action: "course.fee_changed" }))).toContain("c1800001");
      expect(await ids(FILTERS({ branchId: B1, action: "room.updated" }))).toContain("c1800002");
      expect(await ids(FILTERS({ branchId: B2, action: "room.updated" }))).not.toContain("c1800002");
      expect(await ids(FILTERS({ from: "2020-01-01", to: "2020-01-02" }))).toEqual([]);
    });
  });

  it("pages by keyset without gaps or repeats", async () => {
    await scenario(async (tx, as) => {
      await seedEntries(tx, as);
      const f = FILTERS();
      const real = (rows: { id: string; action: string }[]) => rows.filter((r) => r.action !== "audit_log.viewed").map((r) => r.id);
      const all = real((await listAuditLog(staff("owner"), f, null, 1000, { tx })).rows);
      const seen: string[] = [];
      let cursor = null as Awaited<ReturnType<typeof listAuditLog>>["nextCursor"];
      for (let i = 0; i < 1000; i++) {
        const p = await listAuditLog(staff("owner"), f, cursor, 3, { tx });
        seen.push(...real(p.rows));
        if (!p.nextCursor) break;
        cursor = p.nextCursor;
      }
      // Each call also writes an `audit_log.viewed` row (newest), so the check ignores those rows.
      expect(seen).toEqual(all);
      expect(new Set(seen).size).toBe(seen.length);
    });
  });

  it("writes audit_log.viewed once per call with the filters used (AC4)", async () => {
    await scenario(async (tx, as) => {
      await as(staff("owner"));
      const f = FILTERS({ userId: userOf("owner").id, action: "course.fee_changed", branchId: B1, from: "2026-01-01", to: "2026-01-31" });
      await listAuditLog(staff("owner"), f, null, 10, { tx });
      await listAuditLog(staff("owner"), f, { occurredAt: "2026-01-31T00:00:00.000000Z", id: "1" }, 10, { tx });
      const rows = (await tx.execute(sql`select entity_type, entity_id, branch_id, data from audit_log where action = 'audit_log.viewed' order by id`)) as unknown as {
        entity_type: string;
        entity_id: string;
        branch_id: string | null;
        data: Record<string, unknown>;
      }[];
      expect(rows).toHaveLength(2);
      const want = { from: "2026-01-01", to: "2026-01-31", userId: userOf("owner").id, action: "course.fee_changed", branchId: B1 };
      expect(rows[0]).toMatchObject({ entity_type: "tenant", entity_id: A.id, branch_id: null, data: { ...want, paged: false } });
      expect(rows[1].data).toEqual({ ...want, paged: true });
    });
  });
});
