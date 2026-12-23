// Limits on heavy requests per signed-in user (issues #575, #591; migrations 0170, 0171; ADR 0021), as the APP role:
// * app_user_request_hit admits exactly the limit per user, class and window, also in parallel, and
//   reports the first refusal once; users and centers never share a counter;
// * the table is reached only through its two definers; contexts and parameters are checked; cleanup;
// * admitUserRequest reads the center's `limits.*` settings and audits one refusal per window, without
//   personal data; the settings are changed by support only;
// * a family's receipt PDFs are counted per portal account, with their own limit (#591);
// * the rollbacks of 0170 and 0171 and their re-application.
// The parallel case commits (own window length) and deletes its rows; the rest is rolled back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext, UserContext } from "@/db/context";
import { USER_REQUEST_CLASSES, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { admitPortalReceiptDownload, admitUserRequest } from "@/lib/auth/user-request-limit";
import { listCenterRules, saveCenterRules } from "@/lib/settings/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0170, REAPPLY_0170, ROLLBACK_0170 } from "./rollback-0170";
import { REAPPLY_0171, ROLLBACK_0171 } from "./rollback-0171";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: SeedTenant = A): UserContext & { actorType: "user" } => ({
  actorType: "user",
  tenantId: t.id,
  userId: t.users.find((u) => u.role === role)!.id,
  role,
  branchIds: t.branches.map((b) => b.id),
});
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: [] });
const anonymous = (t: SeedTenant = A): RequestContext => ({ actorType: "anonymous", tenantId: t.id, userId: null, role: null, branchIds: [] });

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await app.db
    .transaction(async (tx) => {
      out = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    })
    .catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
  return out as T;
}
async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  let out: T | undefined;
  try {
    await s
      .begin(async (tx) => {
        out = await fn(tx);
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
  } finally {
    await s.end({ timeout: 5 });
  }
  return out as T;
}
const rawContext = (tx: postgres.TransactionSql, c: { tenantId?: string; userId?: string; actor: string }) =>
  tx`select set_config('app.tenant_id', ${c.tenantId ?? ""}, true), set_config('app.actor_type', ${c.actor}, true),
            set_config('app.user_id', ${c.userId ?? ""}, true), set_config('app.role', ${c.actor === "user" ? "owner" : ""}, true),
            set_config('app.branch_ids', '', true)`;
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> => (await tx.execute(q)) as unknown as T[];
const hit = async (tx: Tx, cls: string = "import", max = 2, window = 900): Promise<string> =>
  (await rows<{ o: string }>(tx, sql`select app_user_request_hit(${cls}, ${max}, ${window}) as o`))[0].o;
/** The Postgres error code of a statement run in a savepoint, or null when it passed. */
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => void (await fn(sp)));
    return null;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    return String(c.code);
  }
}

describe("app_user_request_hit", () => {
  it("counts per user, class and center; the first refusal is reported once", async () => {
    const out = await scenario(async (tx, as) => {
      await as(staff("owner"));
      const first = [await hit(tx), await hit(tx), await hit(tx), await hit(tx)];
      const otherClass = await hit(tx, "receipt_download");
      await as(staff("accountant"));
      const otherUser = await hit(tx);
      await as(staff("owner", B));
      const otherCenter = await hit(tx);
      // Still blocked, and a raised limit lets the same window go on.
      await as(staff("owner"));
      return { first, otherClass, otherUser, otherCenter, again: await hit(tx), raised: await hit(tx, "import", 3) };
    });
    expect(out).toEqual({
      first: ["admitted", "admitted", "refused_first", "refused"],
      otherClass: "admitted",
      otherUser: "admitted",
      otherCenter: "admitted",
      again: "refused",
      raised: "admitted",
    });
  });

  it("a new window starts from zero", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const o = staff("owner");
      await rawContext(tx, { tenantId: o.tenantId, userId: o.userId, actor: "user" });
      const call = async () => (await tx`select app_user_request_hit('import', 1, 900) as o`)[0].o as string;
      const before = [await call(), await call()];
      await tx`update user_request_hit set window_start = window_start - interval '900 seconds' where request_class = 'import'`;
      return [...before, await call()];
    });
    expect(out).toEqual(["admitted", "refused_first", "admitted"]);
  });

  it("20 parallel requests of one user: exactly the limit admitted, exactly one first refusal", async () => {
    const o = staff("owner");
    // A window length no other test uses, so the committed rows are this test's own.
    const WINDOW = 86_399;
    const s = postgres(process.env.DATABASE_URL!, { max: 10, onnotice: () => {} });
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      const outcomes = await Promise.all(
        Array.from({ length: 20 }, () =>
          s.begin(async (tx) => {
            await rawContext(tx, { tenantId: o.tenantId, userId: o.userId, actor: "user" });
            return (await tx`select app_user_request_hit('data_export', 7, ${WINDOW}) as o`)[0].o as string;
          }),
        ),
      );
      const n = (x: string) => outcomes.filter((v) => v === x).length;
      expect([n("admitted"), n("refused_first"), n("refused")]).toEqual([7, 1, 12]);
    } finally {
      await owner.begin(async (tx) => {
        await rawContext(tx, { actor: "system" });
        await tx`delete from user_request_hit where window_seconds = ${WINDOW}`;
      });
      await Promise.all([s.end({ timeout: 5 }), owner.end({ timeout: 5 })]);
    }
  });

  it("only a signed-in user counts; parameters are checked; every shared class is accepted", async () => {
    const out = await scenario(async (tx, as) => {
      const res: Record<string, string | null> = {};
      await as(anonymous());
      res.anonymous = await attempt(tx, (sp) => hit(sp));
      await as(system());
      res.system = await attempt(tx, (sp) => hit(sp));
      await as(staff("owner"));
      res.unknownClass = await attempt(tx, (sp) => hit(sp, "login"));
      res.max0 = await attempt(tx, (sp) => hit(sp, "import", 0));
      res.maxHigh = await attempt(tx, (sp) => hit(sp, "import", 100_001));
      res.windowShort = await attempt(tx, (sp) => hit(sp, "import", 1, 59));
      res.windowLong = await attempt(tx, (sp) => hit(sp, "import", 1, 86_401));
      for (const c of USER_REQUEST_CLASSES) res[c] = await attempt(tx, (sp) => hit(sp, c));
      return res;
    });
    expect(out).toEqual({
      anonymous: "42501",
      system: "42501",
      unknownClass: "22023",
      max0: "22023",
      maxHigh: "22023",
      windowShort: "22023",
      windowLong: "22023",
      ...Object.fromEntries(USER_REQUEST_CLASSES.map((c) => [c, null])),
    });
  });
});

describe("user_request_hit: isolation", () => {
  it("the app role reads and writes no counter in any context", async () => {
    const out = await scenario(async (tx, as) => {
      const codes: (string | null)[] = [];
      for (const c of [staff("owner"), system(), anonymous()]) {
        await as(c);
        codes.push(await attempt(tx, (sp) => sp.execute(sql`select user_id, hits from user_request_hit`)));
        codes.push(await attempt(tx, (sp) => sp.execute(sql`update user_request_hit set hits = 1`)));
        codes.push(await attempt(tx, (sp) => sp.execute(sql`delete from user_request_hit`)));
      }
      const [p] = await rows<{ any: boolean }>(
        tx,
        sql`select has_any_column_privilege('iem_app', 'user_request_hit', 'INSERT,UPDATE,REFERENCES')
                or has_column_privilege('iem_app', 'user_request_hit', 'hits', 'SELECT')
                or has_table_privilege('iem_app', 'user_request_hit', 'DELETE,TRUNCATE,TRIGGER') as any`,
      );
      return { codes: [...new Set(codes)], any: p.any };
    });
    expect(out).toEqual({ codes: ["42501"], any: false });
  });

  it("row security (owner role, FORCE): a user's context sees and writes that user's rows only", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const [oa, ac, ob] = [staff("owner"), staff("accountant"), staff("owner", B)];
      const as = (c: UserContext) => rawContext(tx, { tenantId: c.tenantId, userId: c.userId, actor: "user" });
      for (const c of [oa, ac, ob]) {
        await as(c);
        await tx`select app_user_request_hit('import', 5, 900)`;
      }
      const seen: string[][] = [];
      for (const c of [oa, ob]) {
        await as(c);
        seen.push((await tx`select distinct tenant_id || '/' || user_id as k from user_request_hit`).map((r) => r.k as string));
      }
      // Center B's context cannot write a row for center A.
      await as(ob);
      const code = await tx
        .savepoint((sp) => sp`insert into user_request_hit (tenant_id, user_id, request_class, window_start, window_seconds, hits)
                              values (${oa.tenantId}, ${oa.userId}, 'receipt_download', now(), 900, 1)`)
        .then(() => null, (e: { code?: string }) => e.code);
      return { seen, code };
    });
    expect(out.seen).toEqual([staff("owner"), staff("owner", B)].map((c) => [`${c.tenantId}/${c.userId}`]));
    expect(out.code).toBe("42501");
  });

  it("app_user_request_cleanup: system actor without a tenant only; old windows of every center", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const o = staff("owner");
      await rawContext(tx, { tenantId: o.tenantId, userId: o.userId, actor: "user" });
      await tx`select app_user_request_hit('import', 5, 900), app_user_request_hit('receipt_download', 5, 900)`;
      await tx`update user_request_hit set window_start = window_start - interval '2 days' where request_class = 'import'`;
      const code = await tx.savepoint((sp) => sp`select app_user_request_cleanup()`).then(() => null, (e: { code?: string }) => e.code);
      await rawContext(tx, { tenantId: o.tenantId, actor: "system" });
      const withTenant = await tx.savepoint((sp) => sp`select app_user_request_cleanup()`).then(() => null, (e: { code?: string }) => e.code);
      await rawContext(tx, { actor: "system" });
      const [d] = await tx`select app_user_request_cleanup() as n`;
      const left = await tx`select request_class from user_request_hit where user_id = ${o.userId} and window_start > now() - interval '1 day'`;
      const old = await tx`select 1 from user_request_hit where window_start <= now() - interval '1 day'`;
      return { code, withTenant, deleted: (d.n as number) >= 1, live: left.some((r) => r.request_class === "receipt_download"), old: old.length };
    });
    expect(out).toEqual({ code: "42501", withTenant: "42501", deleted: true, live: true, old: 0 });
  });
});

describe("admitUserRequest (AC1, AC2)", () => {
  const headers = new Headers({ "user-agent": "vitest" });
  /** withTenant() on an open transaction: its own transaction becomes a savepoint. */
  const on = (tx: Tx) => tx as unknown as Db;

  it("uses the center's own limit, refuses past it and audits one entry without personal data", async () => {
    const o = staff("owner");
    const out = await scenario(async (tx, as) => {
      // As support sets it (docs/runbooks/user-request-limits.md): the system actor of the center.
      await as(system());
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'limits.receipt_download_max', '5'::jsonb)`);
      const answers: boolean[] = [];
      for (let i = 0; i < 8; i++) answers.push(await admitUserRequest(o, "receipt_download", headers, on(tx)));
      // Center B keeps the default.
      const b: boolean[] = [];
      for (let i = 0; i < 8; i++) b.push(await admitUserRequest(staff("owner", B), "receipt_download", headers, on(tx)));
      await as(o);
      const entries = await rows<{ entity_type: string; entity_id: string; actor_user_id: string; branch_id: string | null; data: unknown }>(
        tx,
        sql`select entity_type, entity_id, actor_user_id, branch_id, data from audit_log where action = 'request.rate_limited'`,
      );
      return { answers, b, entries };
    });
    expect(out.answers).toEqual([true, true, true, true, true, false, false, false]);
    expect(out.b.every(Boolean)).toBe(true);
    expect(out.entries).toEqual([
      {
        entity_type: "app_user",
        entity_id: o.userId,
        actor_user_id: o.userId,
        branch_id: null,
        data: { requestClass: "receipt_download", maxCount: 5, windowMinutes: 15 },
      },
    ]);
  });

  it("the owner neither sees nor changes the limits in the app", async () => {
    const o = staff("owner");
    const out = await scenario(async (tx, as) => {
      await as(o);
      const view = await listCenterRules(tx, o);
      const save = await saveCenterRules({ tx }, o, {
        changes: [{ key: "limits.import_max", version: null, loadedValue: 60, value: 10_000 }],
      });
      return { shown: view.groups.flatMap((g) => g.rules).filter((r) => r.key.startsWith("limits.")).length, save };
    });
    expect(out.shown).toBe(0);
    expect(out.save).toEqual({
      ok: false,
      error: { code: "validation.invalid", fields: { "limits.import_max": "settings.unknown_setting" } },
    });
  });
});

/** A guardian with a portal account in center `t`, written as its owner. */
async function account(tx: Tx, as: (c: RequestContext) => Promise<void>, n: number, t: SeedTenant = A): Promise<string> {
  await as(staff("owner", t));
  const phone = `010980000${n}`;
  const [g] = await rows<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, 'Phụ Huynh Giới Hạn (Mẫu)', ${phone}) returning id`,
  );
  const [a] = await rows<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${t.id}, 'guardian', ${g.id}, ${phone}) returning id`,
  );
  return a.id;
}
const portalHit = async (tx: Tx, id: string | null, cls = "receipt_download", max = 2, window = 900): Promise<string> =>
  (await rows<{ o: string }>(tx, sql`select app_portal_request_hit(${id}::uuid, ${cls}, ${max}, ${window}) as o`))[0].o;

describe("app_portal_request_hit (#591)", () => {
  it("counts per portal account, apart from staff; the first refusal is reported once", async () => {
    const out = await scenario(async (tx, as) => {
      const [one, two] = [await account(tx, as, 1), await account(tx, as, 2)];
      await as(anonymous());
      const first = [await portalHit(tx, one), await portalHit(tx, one), await portalHit(tx, one), await portalHit(tx, one)];
      const other = await portalHit(tx, two);
      await as(staff("owner"));
      return { first, other, staff: await hit(tx, "receipt_download") };
    });
    expect(out).toEqual({ first: ["admitted", "admitted", "refused_first", "refused"], other: "admitted", staff: "admitted" });
  });

  it("anonymous actor of the account's own center only; parameters are checked; counters stay hidden", async () => {
    const out = await scenario(async (tx, as) => {
      const own = await account(tx, as, 1);
      const foreign = await account(tx, as, 2, B);
      const res: Record<string, string | null> = {};
      await as(staff("owner"));
      res.staff = await attempt(tx, (sp) => portalHit(sp, own));
      await as(system());
      res.system = await attempt(tx, (sp) => portalHit(sp, own));
      await as(anonymous());
      res.own = await attempt(tx, (sp) => portalHit(sp, own));
      res.otherCenter = await attempt(tx, (sp) => portalHit(sp, foreign));
      res.noAccount = await attempt(tx, (sp) => portalHit(sp, null));
      res.staffClass = await attempt(tx, (sp) => portalHit(sp, own, "import"));
      res.max0 = await attempt(tx, (sp) => portalHit(sp, own, "receipt_download", 0));
      res.windowShort = await attempt(tx, (sp) => portalHit(sp, own, "receipt_download", 1, 59));
      res.read = await attempt(tx, (sp) => sp.execute(sql`select portal_account_id from user_request_hit`));
      return res;
    });
    expect(out).toEqual({
      staff: "42501",
      system: "42501",
      own: null,
      otherCenter: "23503",
      noAccount: "22023",
      staffClass: "22023",
      max0: "22023",
      windowShort: "22023",
      read: "42501",
    });
  });

  it("the cleanup deletes the ended windows of families too", async () => {
    const left = await ownerRolledBack(async (tx) => {
      await rawContext(tx, { tenantId: A.id, userId: staff("owner").userId, actor: "user" });
      const [g] = await tx`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Giới Hạn (Mẫu)', '0109800001') returning id`;
      const [a] = await tx`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, '0109800001') returning id`;
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      await tx`select app_portal_request_hit(${a.id}, 'receipt_download', 5, 900)`;
      const count = async () => (await tx`select 1 from user_request_hit where portal_account_id = ${a.id}`).length;
      const before = await count();
      await tx`update user_request_hit set window_start = window_start - interval '2 days' where portal_account_id = ${a.id}`;
      await rawContext(tx, { actor: "system" });
      await tx`select app_user_request_cleanup()`;
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      return [before, await count()];
    });
    expect(left).toEqual([1, 0]);
  });

  it("admitPortalReceiptDownload uses the center's own limit and audits one entry, by account id only", async () => {
    const headers = new Headers({ "user-agent": "vitest" });
    const out = await scenario(async (tx, as) => {
      const db = tx as unknown as Db;
      const own = await account(tx, as, 1);
      const foreign = await account(tx, as, 2, B);
      await as(system());
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'limits.portal_receipt_download_max', '5'::jsonb)`);
      const answers: boolean[] = [];
      for (let i = 0; i < 8; i++) answers.push(await admitPortalReceiptDownload({ tenantId: A.id, portalAccountId: own }, headers, db));
      // Center B keeps the default.
      const b: boolean[] = [];
      for (let i = 0; i < 8; i++) b.push(await admitPortalReceiptDownload({ tenantId: B.id, portalAccountId: foreign }, headers, db));
      await as(staff("owner"));
      const entries = await rows(
        tx,
        sql`select actor_type, actor_user_id, entity_type, entity_id, branch_id, data from audit_log where action = 'request.rate_limited'`,
      );
      return { own, answers, b, entries };
    });
    expect(out.answers).toEqual([true, true, true, true, true, false, false, false]);
    expect(out.b.every(Boolean)).toBe(true);
    expect(out.entries).toEqual([
      {
        actor_type: "anonymous",
        actor_user_id: null,
        entity_type: "portal_account",
        entity_id: out.own,
        branch_id: null,
        data: { requestClass: "receipt_download", maxCount: 5, windowMinutes: 15 },
      },
    ]);
  });
});

describe("rollback of 0171 (drizzle/down/0171_portal_request_limit.sql)", () => {
  it("drops the families' counters, keeps the staff ones, and the up file brings the rest back", async () => {
    const o = staff("owner");
    const out = await ownerRolledBack(async (tx) => {
      const state = async () => {
        const [r] = await tx`select
          (select count(*)::int from pg_attribute where attrelid = 'user_request_hit'::regclass and attname in ('id', 'portal_account_id') and not attisdropped) as cols,
          (select pg_get_constraintdef(oid) from pg_constraint where conrelid = 'user_request_hit'::regclass and contype = 'p') as pk,
          (select count(*)::int from pg_proc where proname = 'app_portal_request_hit') as fn,
          app_setting_portal_readable('limits.window_minutes') as readable`;
        return [r.cols, r.pk, r.fn, r.readable];
      };
      await rawContext(tx, { tenantId: o.tenantId, userId: o.userId, actor: "user" });
      const [g] = await tx`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Giới Hạn (Mẫu)', '0109800001') returning id`;
      const [a] = await tx`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, '0109800001') returning id`;
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      await tx`select app_portal_request_hit(${a.id}, 'receipt_download', 5, 900)`;
      await rawContext(tx, { tenantId: o.tenantId, userId: o.userId, actor: "user" });
      const count = async () => (await tx`select app_user_request_hit('import', 1, 900) as o`)[0].o as string;
      const first = await count();
      const before = await state();
      await tx.unsafe(ROLLBACK_0171);
      const down = await state();
      const kept = await count();
      await tx.unsafe(REAPPLY_0171);
      return { first, before, down, kept, up: await state(), again: await count() };
    });
    const now = [2, "PRIMARY KEY (id)", 1, true];
    expect(out).toEqual({
      first: "admitted",
      before: now,
      down: [0, "PRIMARY KEY (tenant_id, user_id, request_class, window_start)", 0, false],
      kept: "refused_first",
      up: now,
      again: "refused",
    });
  });
});

describe("rollback of 0170 (drizzle/down/0170_user_request_limit.sql)", () => {
  const state = async (tx: postgres.TransactionSql) => {
    const [r] = await tx`select to_regclass('public.user_request_hit') is not null as "table",
      (select count(*)::int from pg_proc where proname in ('app_user_request_hit', 'app_user_request_cleanup')) as functions,
      (select pg_get_constraintdef(oid) like '%request.rate_limited%' from pg_constraint where conname = 'audit_log_action_check') as action`;
    return [r.table, r.functions, r.action];
  };

  it("removes the table, the functions and the audit action; the up file brings them back", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0170);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0170);
      return [before, down, await state(tx)];
    });
    expect(out).toEqual([[true, 2, true], [false, 0, false], [true, 2, true]]);
  });

  it("restores the action list of 0158 and refuses while a request.rate_limited entry exists", async () => {
    const error = await ownerRolledBack(async (tx) => {
      const o = staff("owner");
      await rawContext(tx, { tenantId: o.tenantId, userId: o.userId, actor: "user" });
      await tx`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id)
               values (${o.tenantId}, 'user', ${o.userId}, 'request.rate_limited', 'app_user', ${o.userId})`;
      return tx.savepoint((sp) => sp.unsafe(DOWN_0170)).then(() => null, (e: Error) => e.message);
    });
    expect(error).toContain("remove them by hand before rolling back 0170");
    expect(DOWN_0170).toContain("'discount_request.closed'");
  });
});
