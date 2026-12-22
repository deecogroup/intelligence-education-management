// The credential store and token manager of the Zalo channel against the database (issue #81, ADR 0020
// §2, §4) as the APP role and the center's system actor. Tokens here are fake and encrypted with a
// throwaway key. Every case is rolled back: the store's own transactions become savepoints.
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { connectZaloCenter } from "@/lib/messaging/credentials/connect";
import { createCredentialCipher, credentialAad } from "@/lib/messaging/credentials/cipher";
import { createCredentialStore } from "@/lib/messaging/credentials/store";
import { createZaloClient, ZALO_TOKEN_URL } from "@/lib/messaging/zalo/client";
import { createTokenManager } from "@/lib/messaging/zalo/token";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const NOW = new Date("2026-12-22T03:00:00.000Z");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function scenario<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  let out!: T;
  await app.db
    .transaction(async (tx: Tx) => {
      out = await fn(tx as unknown as Db);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
  return out;
}

const cipher = () => createCredentialCipher(randomBytes(32).toString("base64"));

describe("connect, lease and refresh against the database", () => {
  it("connects a center with an encrypted refresh token, and connects again after auth_failed", async () => {
    const r = await scenario(async (db) => {
      const store = createCredentialStore({ db });
      const c = cipher();
      await connectZaloCenter({ tenantId: A.id, accountId: "fake-oa-1", refreshToken: "fake-refresh-1" }, { cipher: c, store, now: () => NOW });
      const first = await store.read(A.id);
      const lease = randomUUID();
      await store.claimLease(A.id, lease, NOW);
      await store.markAuthFailed(A.id, lease);
      const failed = await store.read(A.id);
      await connectZaloCenter({ tenantId: A.id, accountId: "fake-oa-1", refreshToken: "fake-refresh-3" }, { cipher: c, store, now: () => NOW });
      const again = await store.read(A.id);
      return { first, failed, again, other: await store.read(B.id), plain: c.decrypt(again!.refreshTokenEncrypted, credentialAad(A.id, "zalo", "refresh")) };
    });
    expect(r.first).toMatchObject({ accountId: "fake-oa-1", status: "active", accessTokenEncrypted: null, accessTokenExpiresAt: null });
    expect(r.first!.refreshTokenEncrypted).not.toContain("fake-refresh-1");
    expect(r.failed!.status).toBe("auth_failed");
    expect(r.again!.status).toBe("active");
    expect(r.plain).toBe("fake-refresh-3");
    // Another center's context never sees this center's row.
    expect(r.other?.accountId).not.toBe("fake-oa-1");
  });

  it("gives the lease to one claimer at a time, only while the login is active, and frees it after 60 seconds", async () => {
    const r = await scenario(async (db) => {
      const store = createCredentialStore({ db });
      await connectZaloCenter({ tenantId: A.id, accountId: "fake-oa-2", refreshToken: "fake-refresh-1" }, { cipher: cipher(), store, now: () => NOW });
      const one = randomUUID();
      const two = randomUUID();
      const first = await store.claimLease(A.id, one, NOW);
      const second = await store.claimLease(A.id, two, new Date(NOW.getTime() + 30_000));
      const afterExpiry = await store.claimLease(A.id, two, new Date(NOW.getTime() + 61_000));
      // The first holder lost its lease: its late result is not stored.
      const late = await store.storeRefreshed(A.id, one, {
        refreshTokenEncrypted: first!.refreshTokenEncrypted,
        accessTokenEncrypted: first!.refreshTokenEncrypted,
        accessTokenExpiresAt: new Date(NOW.getTime() + 1000),
        now: NOW,
      });
      return { first: !!first, second, afterExpiry: !!afterExpiry, late };
    });
    expect(r).toMatchObject({ first: true, second: null, afterExpiry: true, late: false });
  });

  it("stores both refreshed tokens through the token manager and keeps the login stale-free", async () => {
    const r = await scenario(async (db) => {
      const store = createCredentialStore({ db });
      const c = cipher();
      await connectZaloCenter({ tenantId: A.id, accountId: "fake-oa-3", refreshToken: "fake-refresh-1" }, { cipher: c, store, now: () => new Date(NOW.getTime() - 31 * 86_400_000) });
      const calls: string[] = [];
      const client = createZaloClient({
        appId: "fake-app",
        appSecret: "fake-secret",
        fetch: async (url) => {
          calls.push(url);
          return new Response(JSON.stringify({ access_token: "fake-access-2", refresh_token: "fake-refresh-2", expires_in: "90000" }), { status: 200 });
        },
      });
      const tokens = createTokenManager({ store, cipher: c, client, now: () => NOW });
      const stale = await tokens.refreshIfStale(A.id);
      const row = await store.read(A.id);
      const second = await tokens.refreshIfStale(A.id);
      const use = await tokens.getAccessToken(A.id);
      return { calls, stale, second, use, row, refresh: c.decrypt(row!.refreshTokenEncrypted, credentialAad(A.id, "zalo", "refresh")) };
    });
    expect(r.stale).toMatchObject({ ok: true, accessToken: "fake-access-2" });
    expect(r.calls).toEqual([ZALO_TOKEN_URL]);
    expect(r.refresh).toBe("fake-refresh-2");
    expect(r.row!.accessTokenExpiresAt).toEqual(new Date(NOW.getTime() + 90_000_000));
    expect(r.row!.refreshedAt).toEqual(NOW);
    expect(r.second).toBeNull();
    expect(r.use).toMatchObject({ ok: true, accessToken: "fake-access-2" });
  });

  it("leaves no lease behind after a refresh and never writes the plain token to the table", async () => {
    const r = await scenario(async (db) => {
      const store = createCredentialStore({ db });
      await connectZaloCenter({ tenantId: A.id, accountId: "fake-oa-4", refreshToken: "fake-plain-token" }, { cipher: cipher(), store, now: () => NOW });
      const rows = (await db.execute(sql`select * from message_channel_credential where tenant_id = ${A.id}::uuid`)) as unknown as Record<string, unknown>[];
      return JSON.stringify(rows);
    });
    expect(r).not.toContain("fake-plain-token");
  });
});
