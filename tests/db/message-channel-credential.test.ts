// Provider login of a center's message channel (issue #81, migration 0162, ADR 0020) as the APP
// role: only the system actor of the center reads or writes it, plain tokens are refused, one account
// belongs to one center, only one worker holds the refresh lease, and the rollback. Every case is
// rolled back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { STAFF_ROLES } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0162, ROLLBACK_0162 } from "./rollback-0162";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: [] });
const staff = (role: (typeof STAFF_ROLES)[number]): RequestContext => ({
  tenantId: A.id,
  userId: A.users.find((u) => u.role === role)!.id,
  role,
  branchIds: A.branches.map((b) => b.id),
});
const anonymous: RequestContext = { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] };
/** Shaped like ciphertext; decrypts to nothing. */
const fakeToken = (tail: string) => `v1.fakekey0.${"B".repeat(16)}.${"B".repeat(22)}.${tail}`;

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

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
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
/** The Postgres error code of a statement in a savepoint, or null when it passed. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<string | null> {
  try {
    await tx.transaction((sp) => sp.execute(q));
    return null;
  } catch (e) {
    return String((e as { cause?: { code?: string } }).cause?.code);
  }
}
const all = sql`select tenant_id, status from message_channel_credential`;
const insert = (tenantId: string, account = "test-account", token = fakeToken("x")) =>
  sql`insert into message_channel_credential (tenant_id, channel, account_id, refresh_token_encrypted)
      values (${tenantId}, 'zalo', ${account}, ${token})`;

describe("message_channel_credential (0162)", () => {
  it("is closed to every staff role and to signed-out contexts, for reads and writes", () =>
    scenario(async (tx) => {
      const contexts = [...STAFF_ROLES.filter((r) => A.users.some((u) => u.role === r)).map(staff), anonymous];
      expect(contexts.length).toBeGreaterThan(5);
      for (const c of contexts) {
        await setRequestContext(tx, c);
        const who = c.role ?? "anonymous";
        expect(await rows(tx, all), who).toEqual([]);
        expect(await rows(tx, sql`update message_channel_credential set status = 'active' returning 1`), who).toEqual([]);
        expect(await rows(tx, sql`delete from message_channel_credential returning 1`), who).toEqual([]);
        expect(await attempt(tx, insert(A.id)), who).toBe("42501");
      }
    }));

  it("shows the system actor its own center only, and refuses a row for another", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system());
      expect(await rows(tx, all)).toEqual([{ tenant_id: A.id, status: "auth_failed" }]);
      await tx.execute(sql`delete from message_channel_credential`);
      expect(await attempt(tx, insert(B.id))).toBe("42501");
      expect(await attempt(tx, sql`update message_channel_credential set tenant_id = ${B.id}`)).toBe("42501");
      expect(await attempt(tx, insert(A.id))).toBeNull();
      await setRequestContext(tx, system(B));
      expect(await rows(tx, all)).toEqual([{ tenant_id: B.id, status: "auth_failed" }]);
    }));

  it("refuses a plain token, an unpaired expiry or lease, and an account of another center", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system());
      const set = (q: ReturnType<typeof sql>) => attempt(tx, sql`update message_channel_credential set ${q}`);
      expect(await set(sql`refresh_token_encrypted = 'plain-token'`)).toBe("23514");
      expect(await set(sql`access_token_encrypted = 'plain-token', access_token_expires_at = now()`)).toBe("23514");
      expect(await set(sql`access_token_encrypted = ${fakeToken("a")}`)).toBe("23514");
      expect(await set(sql`refresh_lease_id = ${randomUUID()}`)).toBe("23514");
      expect(await set(sql`account_id = ${`fake-oa-${B.subdomain}`}`)).toBe("23505");
    }));

  it("lets one worker at a time take the refresh lease, and only the holder store the result", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system());
      await tx.execute(sql`update message_channel_credential set status = 'active'`);
      // The statements of ADR 0020 §4.
      const claim = (lease: string) =>
        rows(tx, sql`update message_channel_credential set refresh_lease_id = ${lease}, refresh_lease_until = now() + interval '60 seconds'
                      where channel = 'zalo' and status = 'active' and (refresh_lease_until is null or refresh_lease_until < now()) returning 1`);
      const store = (lease: string) =>
        rows(tx, sql`update message_channel_credential
                        set refresh_token_encrypted = ${fakeToken("next")}, access_token_encrypted = ${fakeToken("access")},
                            access_token_expires_at = now() + interval '1 hour', refreshed_at = now(),
                            refresh_lease_id = null, refresh_lease_until = null
                      where channel = 'zalo' and refresh_lease_id = ${lease} returning 1`);
      const [one, two] = [randomUUID(), randomUUID()];
      expect(await claim(one)).toHaveLength(1);
      expect(await claim(two)).toHaveLength(0);
      expect(await store(two)).toHaveLength(0);
      // The first worker died: the lease runs out, the second takes over, the first can no longer store.
      await tx.execute(sql`update message_channel_credential set refresh_lease_until = now() - interval '1 second'`);
      expect(await claim(two)).toHaveLength(1);
      expect(await store(one)).toHaveLength(0);
      expect(await store(two)).toHaveLength(1);
    }));

  it("adds channel_auth_failed to the message error codes", () =>
    scenario(async (tx) => {
      const defs = await rows<{ conname: string; def: string }>(
        tx,
        sql`select conname, pg_get_constraintdef(oid) as def from pg_constraint
             where conname in ('message_last_error_code_check', 'message_retry_check') order by conname`,
      );
      expect(defs).toHaveLength(2);
      for (const d of defs) expect(d.def, d.conname).toContain("channel_auth_failed");
    }));

  it("rolls back and re-applies, and refuses while a center is connected", () =>
    scenario(async (tx) => {
      const exists = async () => (await rows<{ t: string | null }>(tx, sql`select to_regclass('public.message_channel_credential')::text as t`))[0].t;
      await setRequestContext(tx, system());
      await tx.execute(sql`update message_channel_credential set status = 'active'`);
      await expect(tx.transaction((sp) => sp.execute(sql.raw(ROLLBACK_0162)))).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/disconnect it before rolling back 0162/) },
      });
      await tx.execute(sql`update message_channel_credential set status = 'auth_failed'`);
      await tx.execute(sql.raw(ROLLBACK_0162));
      expect(await exists()).toBeNull();
      await tx.execute(sql.raw(REAPPLY_0162));
      expect(await exists()).toBe("message_channel_credential");
    }, owner.db));
});
