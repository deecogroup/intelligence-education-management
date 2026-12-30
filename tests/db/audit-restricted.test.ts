// Restricted audit entries (issue #227, migration 0034), against the seeded database as the APP
// role (iem_app) unless stated otherwise. Every test runs in a rolled-back transaction, so no
// entry with a recent action is ever committed (older rollbacks list the actions they know).
// * app_audit_action_category() is the single SQL list of restricted actions and must equal
//   AUDIT_RESTRICTED_ACTIONS (src/lib/audit/actions.ts).
// * audit_log_restricted_read (RESTRICTIVE, SELECT): tuition entries are read by owner, branch
//   manager, accountant and sales of the entry's branch only; teacher, HR, anonymous and system
//   contexts read none. Unrestricted entries are read as before (tenant only).
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { AUDIT_ACTIONS, AUDIT_RESTRICTED_ACTIONS, auditActionCategory, writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
/** The seed user's own branches (the owner is given both, as the app does). */
const ctx = (role: StaffRole): RequestContext => {
  const u = user(role);
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
};
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [] };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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

/** A marker in entity_id so the counts see only this test's entries. */
const MARK = `t227-${crypto.randomUUID()}`;

/**
 * Writes, as the owner, one entry of every tuition action at B1, at B2 and without a branch
 * (as course.fee_changed is written), plus unrestricted entries: one at B1 and one by the
 * teacher (their own sign-in). All carry MARK. Not `support.*`: the app's login cannot write those (0194;
 * who reads them: tests/db/support-access.test.ts).
 */
async function writeEntries(tx: Tx): Promise<void> {
  for (const action of Object.keys(AUDIT_RESTRICTED_ACTIONS) as (keyof typeof AUDIT_RESTRICTED_ACTIONS)[]) {
    if (AUDIT_RESTRICTED_ACTIONS[action] === "support") continue;
    for (const branchId of [B1, B2, null]) {
      await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data)
        values (${A.id}, ${branchId}, 'user', ${user("owner").id}, ${action}, 'payment', ${MARK}, '{"amountVnd": 1500000}'::jsonb)`);
    }
  }
  await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id)
    values (${A.id}, ${B1}, 'user', ${user("owner").id}, 'class.updated', 'class', ${MARK})`);
  await tx.execute(sql`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id)
    values (${A.id}, 'user', ${user("teacher").id}, 'auth.sign_in', 'app_user', ${MARK})`);
}

type Seen = { tuition: { b1: number; b2: number; none: number }; other: number };
async function seen(tx: Tx): Promise<Seen> {
  const [r] = (await tx.execute(sql`select
      count(*) filter (where app_audit_action_category(action) = 'tuition' and branch_id = ${B1})::int as b1,
      count(*) filter (where app_audit_action_category(action) = 'tuition' and branch_id = ${B2})::int as b2,
      count(*) filter (where app_audit_action_category(action) = 'tuition' and branch_id is null)::int as none,
      count(*) filter (where app_audit_action_category(action) is null)::int as other
    from audit_log where entity_id = ${MARK}`)) as unknown as { b1: number; b2: number; none: number; other: number }[];
  return { tuition: { b1: r.b1, b2: r.b2, none: r.none }, other: r.other };
}

/** What `viewer` reads of the entries written in the same transaction by the owner. */
async function seenBy(viewer: RequestContext): Promise<Seen> {
  return inRollback(ctx("owner"), async (tx) => {
    await writeEntries(tx);
    await setRequestContext(tx, viewer);
    return seen(tx);
  });
}

/** Tuition actions only (commission entries are written too but counted in commission-rules.test.ts). */
const N = Object.values(AUDIT_RESTRICTED_ACTIONS).filter((c) => c === "tuition").length;

describe("app_audit_action_category()", () => {
  it("equals AUDIT_RESTRICTED_ACTIONS for every action (the list is defined once per side)", async () => {
    const rows = await inRollback(ctx("teacher"), async (tx) =>
      (await tx.execute(sql`select a as action, app_audit_action_category(a) as category
                              from unnest(${sql.raw(`ARRAY[${AUDIT_ACTIONS.map((a) => `'${a}'`).join(",")}]::text[]`)}) a`)) as unknown as {
        action: (typeof AUDIT_ACTIONS)[number];
        category: string | null;
      }[],
    );
    expect(rows).toHaveLength(AUDIT_ACTIONS.length);
    for (const r of rows) expect(r.category, r.action).toBe(auditActionCategory(r.action));
  });

  it("is immutable and NULL for unknown actions", async () => {
    const [r] = await inRollback(ctx("teacher"), async (tx) =>
      (await tx.execute(sql`select app_audit_action_category('no.such_action') as c,
                                   (select provolatile from pg_proc where proname = 'app_audit_action_category') as v`)) as unknown as {
        c: string | null;
        v: string;
      }[],
    );
    expect(r).toEqual({ c: null, v: "i" });
  });
});

describe("audit_log_restricted_read", () => {
  it("hides every tuition entry from teacher and HR; they still read the other entries", async () => {
    for (const role of ["teacher", "hr"] as const) {
      expect(await seenBy(ctx(role)), role).toEqual({ tuition: { b1: 0, b2: 0, none: 0 }, other: 2 });
    }
  });

  it("hides tuition entries from anonymous and system contexts", async () => {
    expect(await seenBy(anonymousContext(A.id))).toEqual({ tuition: { b1: 0, b2: 0, none: 0 }, other: 2 });
    expect(await seenBy(SYSTEM)).toEqual({ tuition: { b1: 0, b2: 0, none: 0 }, other: 2 });
  });

  it("lets owner, branch manager, accountant and sales read tuition entries of their branches", async () => {
    // Seed branches: owner and accountant B1+B2, branch manager B1, sales B2.
    expect(await seenBy(ctx("owner"))).toEqual({ tuition: { b1: N, b2: N, none: N }, other: 2 });
    expect(await seenBy(ctx("accountant"))).toEqual({ tuition: { b1: N, b2: N, none: N }, other: 2 });
    expect(await seenBy(ctx("branch_manager"))).toEqual({ tuition: { b1: N, b2: 0, none: N }, other: 2 });
    expect(await seenBy(ctx("sales"))).toEqual({ tuition: { b1: 0, b2: N, none: N }, other: 2 });
    // A tuition role that holds no branch reads no entry without a branch either.
    expect(await seenBy({ ...ctx("branch_manager"), branchIds: [] })).toEqual({ tuition: { b1: 0, b2: 0, none: 0 }, other: 2 });
  });

  it("still needs the tenant: another center reads nothing", async () => {
    const other: RequestContext = { tenantId: B.id, userId: B.users[0].id, role: B.users[0].role, branchIds: B.branches.map((b) => b.id) };
    expect(await seenBy(other)).toEqual({ tuition: { b1: 0, b2: 0, none: 0 }, other: 0 });
  });

  it("does not stop a teacher's request from writing an entry it cannot read back", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => {
      await writeAudit(tx, {
        action: "payment.voided",
        entityType: "payment",
        entityId: MARK,
        branchId: B1,
        metadata: { enrolmentId: crypto.randomUUID(), amountVnd: 1, ownSameDay: false },
      });
      const mine = await seen(tx);
      await setRequestContext(tx, ctx("accountant"));
      return { teacher: mine.tuition.b1, accountant: (await seen(tx)).tuition.b1 };
    });
    expect(r).toEqual({ teacher: 0, accountant: 1 });
  });
});

describe("rollback of 0034 (drizzle/down/0034_audit_restricted_read.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0034_audit_restricted_read.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const downSql = readFileSync(path.join(DIR, "down", "0034_audit_restricted_read.sql"), "utf8");

  it("drops the policy and functions, and the up file restores them", async () => {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (await tx`select (select count(*)::int from pg_policy where polname = 'audit_log_restricted_read') as policy,
                       (select count(*)::int from pg_proc where proname in ('app_audit_action_category', 'app_can_read_audit_category')) as fns`)[0];
    let out: unknown;
    try {
      await s.begin(async (tx) => {
        const before = await state(tx);
        await tx.unsafe(downSql);
        const down = await state(tx);
        await tx.unsafe(upSql);
        out = { before, down, up: await state(tx) };
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out).toEqual({ before: { policy: 1, fns: 2 }, down: { policy: 0, fns: 0 }, up: { policy: 1, fns: 2 } });
  });
});
