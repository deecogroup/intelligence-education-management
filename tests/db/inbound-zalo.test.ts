// Incoming Zalo messages (issue #135, migration 0186, ADR 0028) as the APP role: who may read and write
// guardian_channel_link, tenant isolation, a merge moves the links, the center of an Official Account
// id, and the rollback. Every case is rolled back.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { resolveTenantByChannelAccount } from "@/db/resolve-tenant";
import { STAFF_ROLES } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0186, ROLLBACK_0186 } from "./rollback-0186";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const staff = (role: (typeof STAFF_ROLES)[number]): RequestContext => ({
  tenantId: A.id,
  userId: A.users.find((u) => u.role === role)!.id,
  role,
  branchIds: A.branches.map((b) => b.id),
});
const anonymous: RequestContext = { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] };
const oa = (t: SeedTenant) => `fake-oa-${t.subdomain}`;
const sender = (t: SeedTenant) => `fake-zalo-user-${t.subdomain}-1`;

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
const links = sql`select tenant_id, external_user_id, guardian_id from guardian_channel_link`;
const insert = (tenantId: string, user: string, guardianId: string) =>
  sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source) values (${tenantId}, 'zalo', ${user}, ${guardianId}, 'simulator')`;

describe("guardian_channel_link (0186)", () => {
  it("is closed to every staff role and to signed-out contexts", () =>
    scenario(async (tx) => {
      const contexts = [...STAFF_ROLES.filter((r) => A.users.some((u) => u.role === r)).map(staff), anonymous];
      expect(contexts.length).toBeGreaterThan(5);
      const guardianId = A.records.studentGuardians[0].guardianId;
      for (const c of contexts) {
        await setRequestContext(tx, c);
        const who = c.role ?? "anonymous";
        expect(await rows(tx, links), who).toEqual([]);
        expect(await rows(tx, sql`delete from guardian_channel_link returning 1`), who).toEqual([]);
        expect(await attempt(tx, insert(A.id, "x1", guardianId)), who).toBe("42501");
      }
    }));

  it("shows the system actor its own center only; a sender or parent of another center never matches", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system(B));
      const [b] = await rows<{ guardian_id: string }>(tx, links);
      await setRequestContext(tx, system());
      const own = await rows<{ tenant_id: string; external_user_id: string }>(tx, links);
      expect(own).toEqual([expect.objectContaining({ tenant_id: A.id, external_user_id: sender(A) })]);
      expect(await rows(tx, sql`select 1 from guardian_channel_link where channel = 'zalo' and external_user_id = ${sender(B)}`)).toEqual([]);
      expect(await attempt(tx, insert(B.id, "x1", b.guardian_id)), "another center's row").toBe("42501");
      expect(await attempt(tx, insert(A.id, "x1", b.guardian_id)), "another center's parent").toBe("23503");
      expect(await rows(tx, sql`delete from guardian_channel_link where tenant_id = ${B.id} returning 1`)).toEqual([]);
    }));

  it("links one Zalo user to one parent, lets a parent have several, and never changes the person", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system());
      const [{ guardian_id }] = await rows<{ guardian_id: string }>(tx, links);
      expect(await attempt(tx, insert(A.id, "second-phone", guardian_id))).toBeNull();
      expect(await attempt(tx, insert(A.id, "second-phone", guardian_id))).toBe("23505");
      expect(await attempt(tx, insert(A.id, "", guardian_id))).toBe("23514");
      expect(await attempt(tx, sql`update guardian_channel_link set external_user_id = 'y'`)).toBe("42501");
      expect(await rows(tx, sql`delete from guardian_channel_link where external_user_id = 'second-phone' returning 1`)).toHaveLength(1);
    }));

  it("moves the links to the kept parent in a merge, and refuses a link to the merged one", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const [keep, merge] = [randomUUID(), randomUUID()];
      for (const id of [keep, merge]) {
        await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${id}, ${A.id}, 'Phụ huynh (FAKE)', ${`0000${randomInt(100_000, 999_999)}`})`);
      }
      await setRequestContext(tx, system());
      await tx.execute(insert(A.id, "u-keep", keep));
      await tx.execute(insert(A.id, "u-merge", merge));
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`select * from app_merge_parents(${keep}, ${merge}, 1, 1, '{"phone": "kept"}'::jsonb)`);
      await setRequestContext(tx, system());
      expect(await rows(tx, sql`select external_user_id as u, guardian_id as g from guardian_channel_link where external_user_id like 'u-%' order by 1`)).toEqual([
        { u: "u-keep", g: keep },
        { u: "u-merge", g: keep },
      ]);
      expect(await attempt(tx, insert(A.id, "u-late", merge))).toBe("23514");
    }));
});

describe("app_tenant_for_channel_account (0186)", () => {
  it("finds the center of an Official Account, and nothing for an unknown one", async () => {
    expect(await resolveTenantByChannelAccount("zalo", oa(A), app.db)).toBe(A.id);
    expect(await resolveTenantByChannelAccount("zalo", oa(B), app.db)).toBe(B.id);
    expect(await resolveTenantByChannelAccount("zalo", "no-such-oa", app.db)).toBeNull();
  });

  it("answers null for a suspended center", () =>
    scenario(async (tx) => {
      await setRequestContext(tx, system());
      await tx.execute(sql`update tenant set status = 'suspended' where id = ${A.id}`);
      expect(await resolveTenantByChannelAccount("zalo", oa(A), tx as unknown as Db)).toBeNull();
      expect(await resolveTenantByChannelAccount("zalo", oa(B), tx as unknown as Db)).toBe(B.id);
    }, owner.db));

  it("is refused inside a center's context and to every other actor; the app role reads no login without a center", () =>
    scenario(async (tx) => {
      const call = sql`select app_tenant_for_channel_account('zalo', ${oa(B)})`;
      for (const c of [system(), staff("owner"), anonymous]) {
        await setRequestContext(tx, c);
        expect(await attempt(tx, call)).toBe("42501");
      }
      await tx.execute(sql`select set_config('app.tenant_id', '', true), set_config('app.actor_type', 'anonymous', true)`);
      expect(await attempt(tx, call)).toBe("42501");
      await tx.execute(sql`select set_config('app.actor_type', 'system', true)`);
      expect(await attempt(tx, call)).toBeNull();
      expect(await rows(tx, sql`select 1 from message_channel_credential`)).toEqual([]);
      expect(await rows(tx, sql`select current_setting('app.tenant_id', true) as t`)).toEqual([{ t: "" }]);
    }));
});

describe("rollback of 0186", () => {
  it("rolls back and re-applies, and refuses while an audit entry carries a new action", () =>
    scenario(async (tx) => {
      const exists = async () => (await rows<{ t: string | null; f: string | null }>(tx, sql`select to_regclass('public.guardian_channel_link')::text as t, to_regprocedure('app_tenant_for_channel_account(text, text)')::text as f`))[0];
      const before = await exists();
      expect(before.t).toBe("guardian_channel_link");
      await tx.execute(sql.raw(ROLLBACK_0186));
      expect(await exists()).toEqual({ t: null, f: null });
      await tx.execute(sql.raw(REAPPLY_0186));
      expect(await exists()).toEqual(before);
      await setRequestContext(tx, system());
      await tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'inbound_message.reviewed', 'inbound_message')`);
      await expect(tx.transaction((sp) => sp.execute(sql.raw(ROLLBACK_0186)))).rejects.toMatchObject({
        cause: { message: expect.stringMatching(/before rolling back 0186/) },
      });
    }, owner.db));
});
