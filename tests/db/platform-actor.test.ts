// Neither the web app's login nor the owner's acts as platform support or writes a support audit entry (issue #185,
// migrations 0185 and 0194; ADR 0027): with app.actor_type = 'platform' they are no actor, write no setting, and
// `platform` audit entries are refused in every context. The support login is `platform` or nobody. Every case runs in
// one transaction that is rolled back.
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0185, REAPPLY_0185, ROLLBACK_0185 } from "./rollback-0185";
import { REAPPLY_0184, ROLLBACK_0184 } from "./rollback-0184";
import { connect, NO_SUPPORT_LOGIN } from "./support-access-helpers";

const [A] = SEED_TENANTS;
const ownerUser = A.users.find((u) => u.role === "owner")!;
const BRANCHES = A.branches.map((b) => b.id).join(",");
type Q = postgres.TransactionSql;

let app: postgres.Sql;
let owner: postgres.Sql;
beforeAll(() => {
  app = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.end({ timeout: 5 });
  await owner?.end({ timeout: 5 });
});

class Rollback extends Error {}
async function rolledBack<T>(db: postgres.Sql, fn: (q: Q) => Promise<T>): Promise<T> {
  let result: T | undefined;
  await db
    .begin(async (q) => {
      result = await fn(q);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
  return result as T;
}

const CONTEXTS = {
  platform: { actor: "platform", user: "", role: "", branches: BRANCHES },
  user: { actor: "user", user: ownerUser.id, role: "owner", branches: BRANCHES },
  system: { actor: "system", user: "", role: "", branches: BRANCHES },
  anonymous: { actor: "anonymous", user: "", role: "", branches: "" },
};
const CONTEXT_NAMES = Object.keys(CONTEXTS) as (keyof typeof CONTEXTS)[];
const as = (q: Q, name: keyof typeof CONTEXTS) => {
  const c = CONTEXTS[name];
  return q`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', ${c.actor}, true),
                  set_config('app.user_id', ${c.user}, true), set_config('app.role', ${c.role}, true),
                  set_config('app.branch_ids', ${c.branches}, true)`;
};
/** "ok", or the SQLSTATE and message of the refusal; the transaction goes on either way. */
const attempt = (q: Q, fn: (sp: Q) => Promise<unknown>): Promise<string> =>
  q.savepoint(async (sp) => void (await fn(sp))).then(
    () => "ok",
    (e: { code?: string; message: string }) => `${e.code} ${e.message}`,
  );
const actorOf = async (q: Q) => (await q<{ a: string | null }[]>`select app_current_actor_type() as a`)[0].a;
const addSetting = (q: Q) => q`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'test.platform_actor', '1'::jsonb)`;
const addEntry = (q: Q, actorType: string) =>
  q`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, ${actorType}, 'permission.denied', 'tenant')`;

describe("platform support is an actor on its own login only (0185, 0194)", () => {
  it("app.actor_type = 'platform' resolves to no actor on the app and the owner login; the others resolve as before", async () => {
    for (const db of [app, owner]) {
      const got = await rolledBack(db, async (q) => {
        const r: Record<string, string | null> = {};
        for (const name of CONTEXT_NAMES) {
          await as(q, name);
          r[name] = await actorOf(q);
        }
        return r;
      });
      expect(got).toEqual({ platform: null, user: "user", system: "system", anonymous: "anonymous" });
    }
  });

  it("the app role posing as platform writes, changes and deletes no setting; the owner still can", async () => {
    const got = await rolledBack(app, async (q) => {
      await as(q, "user");
      const byOwner = await attempt(q, addSetting);
      await as(q, "platform");
      return {
        byOwner,
        insert: await attempt(q, (sp) => sp`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'test.platform_actor_2', '1'::jsonb)`),
        updated: (await q`update tenant_setting set value = '2'::jsonb`).count,
        deleted: (await q`delete from tenant_setting`).count,
      };
    });
    expect(got).toEqual({ byOwner: "ok", insert: expect.stringMatching(/^42501 .*tenant_setting/), updated: 0, deleted: 0 });
  });

  it("no context of the app or the owner login inserts a platform audit entry; other entries pass", async () => {
    for (const db of [app, owner]) {
      const got = await rolledBack(db, async (q) => {
        const r: Record<string, string> = {};
        for (const name of CONTEXT_NAMES) {
          await as(q, name);
          r[name] = await attempt(q, (sp) => addEntry(sp, "platform"));
        }
        await as(q, "system");
        r.other = await attempt(q, (sp) => addEntry(sp, "system"));
        return r;
      });
      const refused = expect.stringMatching(/^42501 .*audit_log_platform_insert/);
      expect(got).toEqual({ platform: refused, user: refused, system: refused, anonymous: refused, other: "ok" });
    }
  });

  it.skipIf(NO_SUPPORT_LOGIN)("the support login is platform or no actor, whatever it sets", async () => {
    const support = connect("support", 1);
    // It may not call the helpers itself; lent for this test only.
    const helpers = "app_current_actor_type(), app_current_user_id(), app_current_role(), app_current_branch_ids()";
    await owner.unsafe(`grant execute on function ${helpers} to iem_support`);
    try {
      const got = await rolledBack(support, async (q) => {
        const r: Record<string, string | null> = {};
        for (const name of CONTEXT_NAMES) {
          await as(q, name);
          r[name] = await actorOf(q);
        }
        return r;
      });
      expect(got).toEqual({ platform: "platform", user: null, system: null, anonymous: null });
    } finally {
      await owner.unsafe(`revoke execute on function ${helpers} from iem_support`);
      await support.end({ timeout: 5 });
    }
  });

  it("the rollback restores the previous function and policies; re-applying closes them again", async () => {
    const got = await rolledBack(owner, async (q) => {
      const state = async () => ({
        fn: (await q<{ d: string }[]>`select pg_get_functiondef('app_current_actor_type()'::regprocedure) as d`)[0].d,
        acl: (await q<{ a: string }[]>`select proacl::text as a from pg_proc where oid = 'app_current_actor_type()'::regprocedure`)[0].a,
        policies: (await q`select policyname, permissive, cmd, qual, with_check from pg_policies where tablename = 'audit_log' order by 1`).map((p) => ({ ...p })),
      });
      const before = await state();
      await q.unsafe(ROLLBACK_0185);
      const down = await state();
      await q.unsafe(REAPPLY_0185);
      const again = await state();
      await q.unsafe(ROLLBACK_0184);
      await q.unsafe(REAPPLY_0184);
      return { before, down, again, chain: await state() };
    });
    expect(got.down.fn).toContain("'platform'");
    expect(got.down.acl).toBe(got.before.acl);
    expect(got.down.policies.map((p) => p.policyname)).toEqual(["audit_log_insert", "audit_log_restricted_read", "audit_log_select"]);
    expect(got.again).toEqual(got.before);
    expect(got.chain).toEqual(got.before);
    expect(ROLLBACK_0184.startsWith(ROLLBACK_0185)).toBe(true);
    expect(ROLLBACK_0185.endsWith(DOWN_0185)).toBe(true);
  });
});
