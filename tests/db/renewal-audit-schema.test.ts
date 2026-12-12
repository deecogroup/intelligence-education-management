// Renewal list schema (issue #127, drizzle/0068_renewal_audit.sql): the ten renewal audit actions,
// their `tuition` audit category (read by exactly the renewal readers), the permission map's
// `renewals`, `renewal_rules` and `renewal_management` entries against the 0063 renewal helpers
// and renewal_guard for all six roles, and the rollback of 0068. Runs as the APP role (iem_app)
// against the seed (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1,
// sales at branch 2, accountant, HR and teacher at both. Every case rolls back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { UserContext } from "@/db/context";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { AUDIT_ACTIONS, writeAudit } from "@/lib/audit";
import { can } from "@/lib/permissions";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ROLLBACK_0059, UP_0059 } from "./rollback-0059";
import { UP_0060 } from "./rollback-0060";
import { DOWN_0068, ROLLBACK_0068, UP_0068 } from "./rollback-0068";
import { REAPPLY_0070, ROLLBACK_0070 } from "./rollback-0070";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const seedUser = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): UserContext => ({
  tenantId: A.id,
  userId: seedUser(role).id,
  role,
  branchIds: role === "owner" ? [B1, B2] : seedUser(role).branchIds,
});
/** A branch the role holds: sales work at branch 2 only, everyone else holds branch 1. */
const homeBranch = (role: StaffRole) => (role === "sales" ? B2 : B1);

const RENEWAL_ACTIONS = [
  "renewal_rule.saved",
  "renewal_rule.deleted",
  "renewal.list_viewed",
  "renewal.created",
  "renewal.renewed",
  "renewal.marked_lost",
  "renewal.reopened",
  "renewal.closed",
  "renewal.contacted",
  "renewal.updated",
  // 0139 (#128 AC3): the reminder preview.
  "renewal.reminder_previewed",
] as const;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: UserContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string };
/** Runs `q` in a savepoint; returns the rows it returned or the Postgres error. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<number | PgFailure> {
  try {
    let n = 0;
    await tx.transaction(async (sp) => {
      n = ((await sp.execute(q)) as unknown as unknown[]).length;
    });
    return n;
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
}

describe("renewal audit actions (0068)", () => {
  it("AUDIT_ACTIONS lists the eleven renewal actions", () => {
    expect(AUDIT_ACTIONS.filter((a) => a.startsWith("renewal"))).toEqual([...RENEWAL_ACTIONS]);
  });

  it("the database accepts every renewal action, each in the tuition family", async () => {
    const renewalId = crypto.randomUUID();
    const out = await inRollback(ctx("owner"), async (tx) => {
      for (const action of RENEWAL_ACTIONS) {
        await writeAudit(tx, { action, entityType: action.startsWith("renewal_rule") ? "renewal_rule" : "renewal", entityId: renewalId, branchId: B1 });
      }
      const written = await rows<{ action: string }>(tx, sql`select action from audit_log where entity_id = ${renewalId} order by id`);
      const cats = await rows<{ action: string; c: string | null }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as c from unnest(${sql.raw(`array[${RENEWAL_ACTIONS.map((a) => `'${a}'`).join(", ")}]`)}::text[]) a`,
      );
      return { written: written.map((w) => w.action), cats };
    });
    expect(out.written).toEqual([...RENEWAL_ACTIONS]);
    for (const { action, c } of out.cats) expect(c, action).toBe("tuition");
  });

  it("renewal entries are read by exactly the renewal readers of the branch (app_can_read_renewal); HR and teachers none", async () => {
    for (const role of STAFF_ROLES) {
      for (const branch of [B1, B2]) {
        const out = await inRollback(ctx(role), async (tx) => {
          const [r] = await rows<{ audit: boolean; renewal: boolean }>(
            tx,
            sql`select app_can_read_audit_category(app_audit_action_category('renewal.marked_lost'), ${branch}::uuid) as audit,
                       app_can_read_renewal(${branch}::uuid) as renewal`,
          );
          return r;
        });
        expect(out.audit, `${role} ${branch === B1 ? "B1" : "B2"}`).toBe(out.renewal);
        expect(out.audit, `${role} map`).toBe(can(ctx(role), "read", "renewals", branch));
      }
    }
  });
});

describe("permission map `renewals`, `renewal_rules`, `renewal_management` and the 0063 helpers agree for all six roles (#127 AC1, AC5)", () => {
  it.each(STAFF_ROLES)("%s", async (role) => {
    const c = ctx(role);
    const branch = homeBranch(role);
    // An open renewal of the role's home branch with a credited salesperson, found as the owner.
    const target = await inRollback(ctx("owner"), async (tx) => {
      const [r] = await rows<{ id: string }>(
        tx,
        sql`select id from renewal where branch_id = ${branch} and status in ('due', 'reminded') and salesperson_user_id is not null order by id limit 1`,
      );
      return r?.id;
    });
    expect(target, "the seed has an open renewal with a salesperson at the branch").toBeTruthy();
    const out = await inRollback(c, async (tx) => {
      const [f] = await rows<{ r: boolean; w: boolean; m: boolean }>(
        tx,
        sql`select app_can_read_renewal(${branch}::uuid) as r, app_can_write_renewal(${branch}::uuid) as w,
                   app_can_manage_renewal_rule(${branch}::uuid) as m`,
      );
      const visible = await attempt(tx, sql`select id from renewal where id = ${target}::uuid`);
      const contact = await attempt(
        tx,
        sql`update renewal set last_contact_at = now(), last_contact_note = 'Đã gọi' where id = ${target}::uuid returning id`,
      );
      const salesperson = await attempt(tx, sql`update renewal set salesperson_user_id = null where id = ${target}::uuid returning id`);
      return { f, visible, contact, salesperson };
    });
    expect(out.f.r, "read").toBe(can(c, "read", "renewals", branch));
    expect(out.f.r, "rules read").toBe(can(c, "read", "renewal_rules", branch));
    expect(out.f.w, "write").toBe(can(c, "write", "renewals", branch));
    expect(out.f.m, "rules write").toBe(can(c, "write", "renewal_rules", branch));
    expect(out.visible, "sees the renewal").toBe(can(c, "read", "renewals", branch) ? 1 : 0);
    // Recording a contact is a renewal write; a reader without it updates nothing (row security).
    expect(out.contact, "records a contact").toBe(can(c, "write", "renewals", branch) ? 1 : 0);
    // Changing the credited salesperson is renewal_management: sales are refused by renewal_guard.
    if (can(c, "write", "renewal_management", branch)) expect(out.salesperson, "changes the salesperson").toBe(1);
    else if (can(c, "write", "renewals", branch)) expect(out.salesperson).toMatchObject({ code: "42501", constraint: "renewal_salesperson_role" });
    else expect(out.salesperson).toBe(0);
  });
});

// ===== Rollback ==================================================================================

describe("rollback of 0068 (drizzle/down/0068_renewal_audit.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const CLEAR = `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY; DELETE FROM audit_log WHERE action LIKE 'renewal%';`;
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ actions: string; cat: string | null; fee: string | null; rule: string | null }[]>`
        select (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions,
               app_audit_action_category('renewal.contacted') as cat,
               app_audit_action_category('enrolment.overdue_override') as fee,
               app_audit_action_category('commission_rule.created') as rule`
    )[0];

  it.each(["renewal.contacted", "renewal_rule.saved"])("refuses while a %s entry exists", async (action) => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR);
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', ${action}, 'renewal', ${crypto.randomUUID()})`;
      await tx.unsafe(ROLLBACK_0070); // newest first: 0077 (students report, #169), 0075 (sales targets, #150), 0073 (stored overdue state, #257), 0072 (commission statements, #153), 0070 (finance report audit action, #270), then 0068
      await tx.unsafe(DOWN_0068);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has renewal entries; remove them by hand before rolling back 0068/);
  });

  it("restores 0067's action list (= 0061's) and 0057's categories, and the up file restores 0068's", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR);
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0070); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070 (restores 0068's list and function), then 0068
      const at0068 = await state(tx);
      await tx.unsafe(DOWN_0068);
      const down = await state(tx);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`); // reach the CHECK, not the tenant policy
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'renewal.contacted', 'renewal', 'x')`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(UP_0068);
      await tx.unsafe(REAPPLY_0070); // 0070, 0072, 0073, 0075, then 0077
      return { before, at0068, down, refused, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before.actions).toContain("'renewal.contacted'");
    expect(out.before).toMatchObject({ cat: "tuition", fee: "tuition", rule: "commission" });
    expect(out.at0068.actions).toContain("'renewal.contacted'");
    expect(out.at0068.actions).not.toContain("commission_statement");
    expect(out.at0068.actions).not.toContain("finance_report");
    expect(out.at0068).toMatchObject({ cat: "tuition", fee: "tuition", rule: "commission" });
    expect(out.down.actions).not.toContain("renewal");
    expect(out.down.actions).toContain("'lead.assigned'");
    expect(out.down).toMatchObject({ cat: null, fee: "tuition", rule: "commission" });
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.up).toEqual(out.before);
  });

  it("rolling back 0059 rolls 0068 back first (ROLLBACK_0059 via ROLLBACK_0061, ROLLBACK_0063, ROLLBACK_0064 and ROLLBACK_0067), and re-applying restores the state", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'renewal.created', 'renewal', ${crypto.randomUUID()})`;
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0059);
      const down = await state(tx);
      await tx.unsafe(UP_0059);
      await tx.unsafe(UP_0060); // 0060, 0061, 0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.down.actions).not.toContain("renewal");
    expect(out.down.actions).not.toContain("lead.");
    expect(out.up).toEqual(out.before);
  });

  it("ROLLBACK_0068 (0077, 0075, 0073, 0072 and 0070 first) clears the renewal entries and leaves 0067's list (= 0061's)", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'renewal_rule.deleted', 'renewal_rule', ${crypto.randomUUID()})`;
      await tx.unsafe(ROLLBACK_0068);
      const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from audit_log where action like 'renewal%'`;
      return { n, down: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.n).toBe(0);
    expect(out.down.actions).toContain("'lead.assigned'");
  });
});
