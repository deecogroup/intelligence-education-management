// Data export bookkeeping (issue #181, migration 0152, ADR 0018) against the database, as the APP
// role: the CHECK lists equal the shared constants, who inserts (an owner, for themselves, a fresh
// request only), who reads (the owner and the system actor of the tenant), who updates (the system
// actor only, along data_export_guard's transitions), nobody deletes, one export in progress per
// center, the 24 hours, the data_export_ready email's recipient check, and the rollback. Every
// case runs in one transaction that is rolled back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import {
  DATA_EXPORT_ERRORS,
  DATA_EXPORT_STATUSES,
  DATA_EXPORT_TTL_HOURS,
  STAFF_MESSAGE_RECIPIENT_STATUS,
  STAFF_ROLES,
  type StaffRole,
} from "@/db/schema";
import { setRequestContext, withTenantSnapshot } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0146, REAPPLY_0146, ROLLBACK_0146, UP_0146 } from "./rollback-0146";
import { CLEAR_0147, DOWN_0147, REAPPLY_0147, ROLLBACK_0147, UP_0147 } from "./rollback-0147";
import { CLEAR_0148, DOWN_0148, REAPPLY_0148, ROLLBACK_0148, UP_0148 } from "./rollback-0148";
import { CLEAR_0149, DOWN_0149, REAPPLY_0149, ROLLBACK_0149, UP_0149 } from "./rollback-0149";
import { CLEAR_0151, DOWN_0151, REAPPLY_0151, ROLLBACK_0151, UP_0151 } from "./rollback-0151";
import { DOWN_0152, REAPPLY_0152, ROLLBACK_0152, UP_0152 } from "./rollback-0152";
import { REAPPLY_0154, ROLLBACK_0154 } from "./rollback-0154";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});
const anonymous = (t: SeedTenant = A): RequestContext => ({
  actorType: "anonymous",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: [],
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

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

/** The Postgres error code of a statement run in a savepoint, or null when it passed. */
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    return String(c.code);
  }
}

/** Rows touched by an UPDATE or DELETE (postgres.js result `count`). */
async function touched(tx: Tx, query: ReturnType<typeof sql>): Promise<number> {
  const r = (await tx.execute(query)) as unknown as { count: number };
  return r.count;
}

/** As the owner of `t`: a new export request; returns its id. */
async function requested(tx: Tx, as: (c: RequestContext) => Promise<void>, t: SeedTenant = A): Promise<string> {
  await as(staff("owner", t));
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into data_export (tenant_id, requested_by) values (${t.id}, ${userOf("owner", t).id}) returning id`,
  );
  return r.id;
}

/** As the system actor: started. */
async function started(tx: Tx, as: (c: RequestContext) => Promise<void>, id: string, t: SeedTenant = A) {
  await as(system(t));
  await tx.execute(sql`update data_export set status = 'running', started_at = now() where id = ${id}`);
}

/** As the system actor: the data_export_ready email and the ready export; returns the message id. */
async function ready(tx: Tx, as: (c: RequestContext) => Promise<void>, id: string, t: SeedTenant = A): Promise<string> {
  await as(system(t));
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into staff_message (tenant_id, message_type, user_id) values (${t.id}, 'data_export_ready', ${userOf("owner", t).id}) returning id`,
  );
  await tx.execute(sql`update data_export
                          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id,
                              byte_size = 1234, table_count = 80, file_count = 2, staff_message_id = ${m.id},
                              finished_at = now(), expires_at = now() + interval '24 hours'
                        where id = ${id}`);
  return m.id;
}

async function checkDef(tx: Tx, name: string): Promise<string> {
  const [r] = await rows<{ def: string }>(tx, sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = ${name}`);
  return r.def;
}

describe("data_export: lists and shape", () => {
  it("the CHECK lists and the 24 hours equal the shared constants", async () => {
    const out = await scenario(async (tx) => ({
      status: await checkDef(tx, "data_export_status_check"),
      error: await checkDef(tx, "data_export_error_code_check"),
      expires: await checkDef(tx, "data_export_expires_check"),
    }));
    const quoted = (xs: readonly string[]) => xs.map((x) => `'${x}'::text`).join(", ");
    expect(out.status).toContain(`ARRAY[${quoted(DATA_EXPORT_STATUSES)}]`);
    expect(out.error).toContain(`ARRAY[${quoted(DATA_EXPORT_ERRORS)}]`);
    expect(out.expires).toContain(`'${String(DATA_EXPORT_TTL_HOURS).padStart(2, "0")}:00:00'::interval`);
  });

  it("holds no token, secret or file name: the download needs the signed-in owner", async () => {
    const cols = await scenario(async (tx) =>
      (
        await rows<{ column_name: string }>(
          tx,
          sql`select column_name from information_schema.columns where table_name = 'data_export' order by column_name`,
        )
      ).map((r) => r.column_name),
    );
    expect(cols.filter((c) => /token|hash|secret|link|url|name|email/.test(c))).toEqual([]);
  });
});

describe("data_export: insert and read", () => {
  it("an owner asks for themselves, queued and bare; no other role, the system or the anonymous actor can", async () => {
    const out = await scenario(async (tx, as) => {
      const res: Record<string, string | null> = {};
      for (const role of STAFF_ROLES) {
        await as(staff(role));
        res[role] = await attempt(tx, (sp) =>
          sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf(role).id})`),
        );
      }
      await as(staff("owner"));
      res["owner:for someone else"] = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf("hr").id})`),
      );
      res["owner:already running"] = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by, status, started_at)
                       values (${A.id}, ${userOf("owner").id}, 'running', now())`),
      );
      res["owner:other tenant"] = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${B.id}, ${userOf("owner", B).id})`),
      );
      await as(system());
      res.system = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf("owner").id})`),
      );
      await as(anonymous());
      res.anonymous = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf("owner").id})`),
      );
      return res;
    });
    const expected: Record<string, string | null> = {};
    for (const role of STAFF_ROLES) expected[role] = role === "owner" ? null : "42501";
    expect(out).toEqual({
      ...expected,
      "owner:for someone else": "42501",
      "owner:already running": "42501",
      "owner:other tenant": "42501",
      system: "42501",
      anonymous: "42501",
    });
  });

  it("one export in progress per center: a second request while one is queued or running is refused", async () => {
    const out = await scenario(async (tx, as) => {
      const first = await requested(tx, as);
      const whileQueued = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf("owner").id})`),
      );
      await started(tx, as, first);
      await as(staff("owner"));
      const whileRunning = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf("owner").id})`),
      );
      // Another center is not blocked by it.
      await as(staff("owner", B));
      const otherCenter = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${B.id}, ${userOf("owner", B).id})`),
      );
      await ready(tx, as, first);
      await as(staff("owner"));
      const afterReady = await attempt(tx, (sp) =>
        sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf("owner").id})`),
      );
      return { whileQueued, whileRunning, otherCenter, afterReady };
    });
    expect(out).toEqual({ whileQueued: "23505", whileRunning: "23505", otherCenter: null, afterReady: null });
  });

  it("the owner and the system actor read the center's exports; other roles, the anonymous actor and another center none", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await requested(tx, as);
      const seen: Record<string, number> = {};
      const count = async () =>
        (await rows<{ n: number }>(tx, sql`select count(*)::int as n from data_export where id = ${id}`))[0].n;
      for (const role of STAFF_ROLES) {
        await as(staff(role));
        seen[role] = await count();
      }
      await as(system());
      seen.system = await count();
      await as(anonymous());
      seen.anonymous = await count();
      await as(staff("owner", B));
      seen["owner B"] = await count();
      await as(system(B));
      seen["system B"] = await count();
      return seen;
    });
    const expected: Record<string, number> = {};
    for (const role of STAFF_ROLES) expected[role] = role === "owner" ? 1 : 0;
    expect(out).toEqual({ ...expected, system: 1, anonymous: 0, "owner B": 0, "system B": 0 });
  });
});

describe("data_export: updates (system only) and data_export_guard", () => {
  it("only the system actor updates; nobody deletes", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await requested(tx, as);
      const res: Record<string, number | string | null> = {};
      for (const role of STAFF_ROLES) {
        await as(staff(role));
        res[`update:${role}`] = await touched(tx, sql`update data_export set status = 'running', started_at = now() where id = ${id}`);
      }
      await as(system(B));
      res["update:system B"] = await touched(tx, sql`update data_export set status = 'running', started_at = now() where id = ${id}`);
      await as(system());
      res["update:system"] = await touched(tx, sql`update data_export set status = 'running', started_at = now() where id = ${id}`);
      await as(staff("owner"));
      res["delete:owner"] = await attempt(tx, (sp) => sp.execute(sql`delete from data_export where id = ${id}`));
      await as(system());
      res["delete:system"] = await attempt(tx, (sp) => sp.execute(sql`delete from data_export where id = ${id}`));
      return res;
    });
    const expected: Record<string, number | string | null> = {};
    for (const role of STAFF_ROLES) expected[`update:${role}`] = 0;
    expect(out).toEqual({
      ...expected,
      "update:system B": 0,
      "update:system": 1,
      "delete:owner": "42501",
      "delete:system": "42501",
    });
  });

  it("follows queued -> running -> ready -> expired, stamps the 24 hours, and refuses any other move or change", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await requested(tx, as);
      await as(system());
      const upd = (q: ReturnType<typeof sql>) => attempt(tx, (sp) => sp.execute(q));
      const res: Record<string, string | null> = {};
      res.queuedToReady = await upd(sql`update data_export
          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id, byte_size = 1, table_count = 1,
              file_count = 0, finished_at = now(), expires_at = now() + interval '24 hours' where id = ${id}`);
      res.queuedToExpired = await upd(sql`update data_export set status = 'expired' where id = ${id}`);
      res.otherRequester = await upd(sql`update data_export set requested_by = ${userOf("hr").id} where id = ${id}`);
      res.toRunning = await upd(sql`update data_export set status = 'running', started_at = now() where id = ${id}`);
      res.runningAgain = await upd(sql`update data_export set status = 'running', started_at = now() where id = ${id}`);
      res.runningWithCounts = await upd(sql`update data_export set table_count = 3 where id = ${id}`);
      res.readyBackdated = await upd(sql`update data_export
          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id, byte_size = 1, table_count = 1,
              file_count = 0, finished_at = now() - interval '1 hour', expires_at = now() + interval '23 hours' where id = ${id}`);
      res.readyLonger = await upd(sql`update data_export
          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id, byte_size = 1, table_count = 1,
              file_count = 0, finished_at = now(), expires_at = now() + interval '48 hours' where id = ${id}`);
      res.readyOtherKey = await upd(sql`update data_export
          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/imports/' || id, byte_size = 1, table_count = 1,
              file_count = 0, finished_at = now(), expires_at = now() + interval '24 hours' where id = ${id}`);
      res.readyOtherTenantKey = await upd(sql`update data_export
          set status = 'ready', storage_key = ${`tenants/${B.id}/exports/`} || id, byte_size = 1, table_count = 1,
              file_count = 0, finished_at = now(), expires_at = now() + interval '24 hours' where id = ${id}`);
      res.readyNoCounts = await upd(sql`update data_export
          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id, finished_at = now(),
              expires_at = now() + interval '24 hours' where id = ${id}`);
      res.ready = await upd(sql`update data_export
          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id, byte_size = 1, table_count = 1,
              file_count = 0, finished_at = now(), expires_at = now() + interval '24 hours' where id = ${id}`);
      res.readyLaterExtended = await upd(sql`update data_export set expires_at = expires_at + interval '1 day' where id = ${id}`);
      res.readyToFailed = await upd(sql`update data_export set status = 'failed', error_code = 'internal_error' where id = ${id}`);
      res.expiredKeepsKey = await upd(sql`update data_export set status = 'expired' where id = ${id}`);
      res.expired = await upd(sql`update data_export set status = 'expired', storage_key = null where id = ${id}`);
      res.expiredBack = await upd(sql`update data_export
          set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id where id = ${id}`);
      return res;
    });
    expect(out).toEqual({
      queuedToReady: "23514",
      queuedToExpired: "23514",
      otherRequester: "42501", // no UPDATE grant on requested_by (the guard would refuse it too)
      toRunning: null,
      runningAgain: null,
      runningWithCounts: "23514",
      readyBackdated: "23514",
      readyLonger: "23514",
      readyOtherKey: "23514",
      readyOtherTenantKey: "23514",
      readyNoCounts: "23514",
      ready: null,
      readyLaterExtended: "23514",
      readyToFailed: "23514",
      expiredKeepsKey: "23514",
      expired: null,
      expiredBack: "23514",
    });
  });

  it("fails from queued or running with an error code and now(); failed is final", async () => {
    const out = await scenario(async (tx, as) => {
      const upd = (q: ReturnType<typeof sql>) => attempt(tx, (sp) => sp.execute(q));
      const first = await requested(tx, as);
      await as(system());
      const noCode = await upd(sql`update data_export set status = 'failed', finished_at = now() where id = ${first}`);
      const queuedFailed = await upd(sql`update data_export set status = 'failed', error_code = 'requester_not_owner', finished_at = now() where id = ${first}`);
      const again = await upd(sql`update data_export set status = 'running', started_at = now(), error_code = null, finished_at = null where id = ${first}`);
      const second = await requested(tx, as);
      await started(tx, as, second);
      const runningFailed = await upd(sql`update data_export set status = 'failed', error_code = 'too_large', finished_at = now() where id = ${second}`);
      return { noCode, queuedFailed, again, runningFailed };
    });
    expect(out).toEqual({ noCode: "23514", queuedFailed: null, again: "23514", runningFailed: null });
  });
});

describe("app_staff_message_recipient: data_export_ready", () => {
  it("allowed only while the login is an active owner and the export is ready and not expired", async () => {
    expect(STAFF_MESSAGE_RECIPIENT_STATUS.data_export_ready).toBe("active");
    const out = await scenario(async (tx, as) => {
      const allowed = async (messageId: string) =>
        (
          await rows<{ recipient_allowed: boolean }>(
            tx,
            sql`select recipient_allowed from app_staff_message_recipient(${messageId}::uuid)`,
          )
        )[0]?.recipient_allowed ?? null;
      const id = await requested(tx, as);
      await started(tx, as, id);
      const msg = await ready(tx, as, id);
      const whileReady = await allowed(msg);
      // A message whose export is not linked to it (no ready export points at it).
      const [loose] = await rows<{ id: string }>(
        tx,
        sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'data_export_ready', ${userOf("owner").id}) returning id`,
      );
      const unlinked = await allowed(loose.id);
      // To a login that is not an owner.
      const [toHr] = await rows<{ id: string }>(
        tx,
        sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'data_export_ready', ${userOf("hr").id}) returning id`,
      );
      const notOwner = await allowed(toHr.id);
      await tx.execute(sql`update data_export set status = 'expired', storage_key = null where id = ${id}`);
      const afterExpiry = await allowed(msg);
      return { whileReady, unlinked, notOwner, afterExpiry };
    });
    expect(out).toEqual({ whileReady: true, unlinked: false, notOwner: false, afterExpiry: false });
  });
});

describe("withTenantSnapshot (the export's read)", () => {
  it("runs in the owner's context, repeatable read and read only", async () => {
    const owner = staff("owner");
    const out = await withTenantSnapshot(
      owner,
      async (tx) => {
        const [r] = await rows<{ iso: string; ro: string; tenant: string; role: string }>(
          tx,
          sql`select current_setting('transaction_isolation') as iso, current_setting('transaction_read_only') as ro,
                     app_current_tenant_id()::text as tenant, app_current_role() as role`,
        );
        const write = await attempt(tx, (sp) =>
          sp.execute(sql`insert into data_export (tenant_id, requested_by) values (${A.id}, ${userOf("owner").id})`),
        );
        return { ...r, write };
      },
      app.db,
    );
    expect(out).toEqual({ iso: "repeatable read", ro: "on", tenant: A.id, role: "owner", write: "25006" });
  });
});

describe("rollback of 0152", () => {
  it("refuses while an export is ready; ROLLBACK_0152 drops the table and REAPPLY_0152 restores it; 0151's, 0149's and 0146's chains go through it", async () => {
    const owner = (await import("postgres")).default(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: Record<string, unknown> = {};
    class Done extends Error {}
    try {
      await owner.begin(async (tx) => {
        await dropAuditRowsOutside(tx, ROLLBACK_0146);
        const has = async () => (await tx.unsafe(`select to_regclass('public.data_export') is not null as t`))[0].t as boolean;
        const ctx = (actor: string, role = "", user = "") =>
          tx.unsafe(`select set_config('app.tenant_id', '${A.id}', true), set_config('app.actor_type', '${actor}', true),
                            set_config('app.role', '${role}', true), set_config('app.user_id', '${user}', true),
                            set_config('app.branch_ids', '${A.branches.map((b) => b.id).join(",")}', true)`);
        const ownerId = userOf("owner").id;
        await ctx("user", "owner", ownerId);
        const [e] = await tx.unsafe(`insert into data_export (tenant_id, requested_by) values ('${A.id}', '${ownerId}') returning id`);
        await ctx("system");
        await tx.unsafe(`update data_export set status = 'running', started_at = now() where id = '${e.id}'`);
        await tx.unsafe(`update data_export set status = 'ready', storage_key = 'tenants/' || tenant_id || '/exports/' || id,
                           byte_size = 1, table_count = 1, file_count = 0, finished_at = now(),
                           expires_at = now() + interval '24 hours' where id = '${e.id}'`);
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0152))
          .then(() => "ran")
          .catch((err: Error) => (/wait until it has expired before rolling back 0152/.test(err.message) ? "refused" : err.message));
        await tx.unsafe(`update data_export set status = 'expired', storage_key = null where id = '${e.id}'`);
        await tx.unsafe(ROLLBACK_0152);
        const down = await has();
        const typeList = (await tx.unsafe(`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'staff_message_message_type_check'`))[0].d as string;
        await tx.unsafe(REAPPLY_0152);
        const up = await has();
        await tx.unsafe(ROLLBACK_0146);
        const at0144 = await has();
        await tx.unsafe(REAPPLY_0146);
        out = { refused, down, typeListBack: !typeList.includes("data_export_ready"), up, at0144, last: await has() };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await owner.end({ timeout: 5 });
    }
    expect(out).toEqual({ refused: "refused", down: false, typeListBack: true, up: true, at0144: false, last: true });
    // 0154 (consent withdrawal, #175, idx 119) is newer: rolled back first, re-applied last.
    expect(ROLLBACK_0152).toBe(`${ROLLBACK_0154}\n${DOWN_0152}`);
    expect(REAPPLY_0152).toBe(`${UP_0152}\n${REAPPLY_0154}`);
    expect(ROLLBACK_0151).toBe(`${ROLLBACK_0152}\n${CLEAR_0151}\n${DOWN_0151}`);
    expect(REAPPLY_0151).toBe(`${UP_0151}\n${REAPPLY_0152}`);
    expect(ROLLBACK_0149).toBe(`${ROLLBACK_0151}\n${CLEAR_0149}\n${DOWN_0149}`);
    expect(REAPPLY_0149).toBe(`${UP_0149}\n${REAPPLY_0151}`);
    expect(ROLLBACK_0148).toBe(`${ROLLBACK_0149}\n${CLEAR_0148}\n${DOWN_0148}`);
    expect(REAPPLY_0148).toBe(`${UP_0148}\n${REAPPLY_0149}`);
    expect(ROLLBACK_0147).toBe(`${ROLLBACK_0148}\n${CLEAR_0147}\n${DOWN_0147}`);
    expect(REAPPLY_0147).toBe(`${UP_0147}\n${REAPPLY_0148}`);
    expect(ROLLBACK_0146).toBe(`${ROLLBACK_0147}\n${DOWN_0146}`);
    expect(REAPPLY_0146).toBe(`${UP_0146}\n${REAPPLY_0147}`);
  });
});
