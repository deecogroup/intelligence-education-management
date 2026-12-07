// Message send log (issue #42, drizzle/0007_message_send_log.sql, narrowed by
// drizzle/0008_job_context_and_schedule_hardening.sql, ADR 0009). Runs as the APP
// role. The generic checks (forced RLS, tenant_id NOT NULL, tenant-led index, no rows without
// context, rows in both tenants and none of the other) run in tenancy.test.ts.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { withSystemActor, withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;

function staff(role: StaffRole, t = A): RequestContext {
  const u = t.users.find((x) => x.role === role)!;
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
  };
}
/** The portal sign-in flow: the anonymous actor. */
const preSignIn = (t = A): RequestContext => anonymousContext(t.id);

let app: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the query to fail");
}

class Rollback extends Error {}
/** Run `fn` inside withTenant and roll back, so tests leave the seed intact. */
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) =>
  pgError(inRolledBack(c, (tx) => tx.execute(q)));
const countIn = async (c: RequestContext) =>
  (await withTenant(c, (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from message_send_log`), app.db))[0].n;

const insert = (
  tenantId: string,
  { channel = "fake", masked = "*******678", status = "sent", error = null as string | null } = {},
) =>
  sql`insert into message_send_log (tenant_id, channel, purpose, recipient_masked, status, error_code)
      values (${tenantId}, ${channel}, 'portal_sign_in', ${masked}, ${status}, ${error})`;

describe("message_send_log grants (append-only)", () => {
  it("the app role may SELECT and INSERT only", async () => {
    const r = await withTenant(
      staff("owner"),
      (tx) =>
        rows<{ privs: string }>(
          tx,
          sql`select string_agg(privilege_type, ',' order by privilege_type) as privs
              from information_schema.role_table_grants
              where grantee = 'iem_app' and table_schema = 'public' and table_name = 'message_send_log'`,
        ),
      app.db,
    );
    expect(r[0].privs).toBe("INSERT,SELECT");
  });

  it("nobody can update or delete an entry", async () => {
    for (const c of [staff("owner"), preSignIn()]) {
      expect(await failsIn(c, sql`update message_send_log set status = 'failed', error_code = 'send_failed'`)).toMatch(
        /permission denied/,
      );
      expect(await failsIn(c, sql`delete from message_send_log`)).toMatch(/permission denied/);
    }
  });
});

describe("who writes the send log", () => {
  it("the pre-sign-in context (portal sign-in flow) inserts for its own center", async () => {
    const n = await inRolledBack(preSignIn(), async (tx) => {
      await tx.execute(insert(A.id));
      return 1;
    });
    expect(n).toBe(1);
  });

  it("the system actor (message queue jobs) inserts for its own center, never another", async () => {
    const run = (target: string) =>
      withSystemActor(
        A.id,
        async (tx) => {
          await tx.execute(insert(target));
          throw new Rollback();
        },
        app.db,
      ).catch((e) => {
        if (e instanceof Rollback) return "inserted";
        const err = e as { message: string; cause?: { message?: string } };
        return err.cause?.message ?? err.message;
      });
    expect(await run(A.id)).toBe("inserted");
    expect(await run(B.id)).toMatch(/row-level security/);
  });

  it("a context with no actor type (hand-made, no user) cannot insert", async () => {
    const q = sql`select set_config('app.tenant_id', ${A.id}, true)`;
    const msg = await pgError(
      app.db.transaction(async (tx) => {
        await tx.execute(q);
        await tx.execute(insert(A.id));
      }),
    );
    expect(msg).toMatch(/row-level security/);
  });

  it("no signed-in staff role can insert, the owner included", async () => {
    for (const role of STAFF_ROLES) {
      expect(await failsIn(staff(role), insert(A.id)), role).toMatch(/row-level security/);
    }
  });

  it("cannot insert rows for another center", async () => {
    expect(await failsIn(preSignIn(A), insert(B.id))).toMatch(/row-level security/);
  });

  it("INSERT ... RETURNING fails outside an owner context (writers must not use it)", async () => {
    const q = sql`insert into message_send_log (tenant_id, channel, purpose, recipient_masked, status)
                  values (${A.id}, 'fake', 'portal_sign_in', '*******678', 'sent') returning id`;
    expect(await failsIn(preSignIn(), q)).toMatch(/row-level security/);
  });
});

describe("who reads the send log", () => {
  it("the owner reads the center's entries", async () => {
    expect(await countIn(staff("owner"))).toBeGreaterThan(0);
    expect(await countIn(staff("owner", B))).toBeGreaterThan(0);
  });

  it("every other staff role, the pre-sign-in context and the system actor read nothing", async () => {
    for (const role of STAFF_ROLES.filter((r) => r !== "owner")) {
      expect(await countIn(staff(role)), role).toBe(0);
    }
    expect(await countIn(preSignIn())).toBe(0);
    const n = await withSystemActor(
      A.id,
      async (tx) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from message_send_log`))[0].n,
      app.db,
    );
    expect(n).toBe(0);
  });

  it("app.role = owner without the user actor reads nothing", async () => {
    const n = await inRolledBack(preSignIn(), async (tx) => {
      await tx.execute(sql`select set_config('app.role', 'owner', true)`);
      return (await rows<{ n: number }>(tx, sql`select count(*)::int as n from message_send_log`))[0].n;
    });
    expect(n).toBe(0);
  });

  it("an owner sees a new entry of their center, never one of another center", async () => {
    const seen = await inRolledBack(preSignIn(B), async (tx) => {
      await tx.execute(insert(B.id, { masked: "*******999" }));
      // Same transaction, now as A's owner (contexts are transaction-local settings).
      await tx.execute(sql`select set_config('app.tenant_id', ${A.id}, true),
        set_config('app.user_id', ${staff("owner").userId!}, true), set_config('app.role', 'owner', true),
        set_config('app.branch_ids', ${staff("owner").branchIds.join(",")}, true),
        set_config('app.actor_type', 'user', true)`);
      return rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from message_send_log where recipient_masked = '*******999'`,
      );
    });
    expect(seen[0].n).toBe(0);
  });
});

describe("what an entry may hold", () => {
  it("never a full or partly masked phone number", async () => {
    for (const masked of ["0912345678", "***45678", "*******67a", "+84*****678", "*******5678"]) {
      expect(await failsIn(preSignIn(), insert(A.id, { masked })), masked).toMatch(/recipient_masked_check/);
    }
  });

  it("status and error code agree; channels and errors are from the lists", async () => {
    expect(await failsIn(preSignIn(), insert(A.id, { status: "sent", error: "send_failed" }))).toMatch(
      /status_error_check/,
    );
    expect(await failsIn(preSignIn(), insert(A.id, { status: "failed" }))).toMatch(/status_error_check/);
    expect(await failsIn(preSignIn(), insert(A.id, { channel: "email" }))).toMatch(/channel_check/);
    expect(await failsIn(preSignIn(), insert(A.id, { status: "refused", error: "1234" }))).toMatch(/error_code_check/);
    for (const [channel, status, error] of [
      ["sms", "refused", "fake_phone_refused"],
      ["zalo", "refused", "invalid_phone"],
      ["sms", "failed", "send_failed"],
    ] as const) {
      await inRolledBack(preSignIn(), (tx) => tx.execute(insert(A.id, { channel, status, error })));
    }
  });
});
