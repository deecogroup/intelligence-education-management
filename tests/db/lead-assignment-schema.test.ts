// Lead assignment schema (issue #109, drizzle/0061_lead_assigned_audit.sql): the lead.assigned
// audit action, the permission map's `lead_assignment` entry against app_lead_assign() for all
// six roles (the database layer is 0051's), and the rollback of 0061. Runs as the APP role
// (iem_app) against the seed (scripts/db/seed-data.mts): tenant A, the branch manager works at
// branch 1, sales at branch 2, accountant, HR and teacher at both; one seed lead per branch.
// Every case rolls back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { UserContext } from "@/db/context";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import { can } from "@/lib/permissions";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ROLLBACK_0059 } from "./rollback-0059";
import { DOWN_0061, UP_0061 } from "./rollback-0061";
import { REAPPLY_0068, ROLLBACK_0068 } from "./rollback-0068";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const g = A.records.growth;
const seedUser = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): UserContext => ({
  tenantId: A.id,
  userId: seedUser(role).id,
  role,
  branchIds: role === "owner" ? [B1, B2] : seedUser(role).branchIds,
});
/** A branch the role holds: sales work at branch 2 only, everyone else holds branch 1. */
const homeBranch = (role: StaffRole) => (role === "sales" ? B2 : B1);
const seedLead = (branchId: string) => g.leads.find((l) => l.branchId === branchId)!.studentId;
/** Enrolled students without a lead row: new leads in these tests. */
const plain = (branchId: string) =>
  A.records.students.filter((s) => s.branchId === branchId && s.status === "enrolled" && s.importJobId === null)[0].id;
/** Another user eligible as salesperson at the role's home branch (app_lead_assignee_ok): the owner, or for the owner the branch's manager or sales user. */
const otherEligible = (role: StaffRole) =>
  role !== "owner" ? seedUser("owner").id : homeBranch(role) === B1 ? seedUser("branch_manager").id : seedUser("sales").id;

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
/** Runs `q` in a savepoint; returns "ok" or the Postgres error. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<"ok" | PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
}
const assign = (studentId: string, userId: string | null) => sql`select app_lead_assign(${studentId}::uuid, ${userId}::uuid, null::text)`;

describe("lead.assigned audit action (0061)", () => {
  it("the database accepts lead.assigned, unrestricted", async () => {
    const id = seedLead(B2);
    const metadata = { eventId: crypto.randomUUID(), fromUserId: null, toUserId: ctx("sales").userId, mode: "take", memoSet: false };
    const out = await inRollback(ctx("sales"), async (tx) => {
      await writeAudit(tx, { action: "lead.assigned", entityType: "student", entityId: id, branchId: B2, metadata });
      const written = await rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where action = 'lead.assigned' and entity_id = ${id}`,
      );
      const [cat] = await rows<{ c: string | null }>(tx, sql`select app_audit_action_category('lead.assigned') as c`);
      return { written, cat };
    });
    expect(out.written.map((w) => w.data)).toEqual([metadata]);
    expect(out.cat).toEqual({ c: null });
  });
});

describe("permission map `lead_assignment` and app_lead_assign agree for all six roles (#109 AC3, AC6)", () => {
  it.each(STAFF_ROLES)("%s", async (role) => {
    const c = ctx(role);
    const branch = homeBranch(role);
    const other = otherEligible(role);
    const out = await inRollback(c, async (tx) => {
      // Writers of leads get a fresh unassigned lead; the others try the seed lead.
      const created = await attempt(tx, sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${plain(branch)}, ${branch})`);
      const target = created === "ok" ? plain(branch) : seedLead(branch);
      const take = await attempt(tx, assign(target, c.userId));
      const give = await attempt(tx, assign(target, other));
      const unassign = await attempt(tx, assign(target, null));
      return { take, give, unassign };
    });
    const may = (subjectUserId: string | null) => can(c, "write", "lead_assignment", branch, { subjectUserId });
    const check = (label: string, allowed: boolean, got: "ok" | PgFailure) => {
      if (allowed) expect(got, `${role} ${label}`).toBe("ok");
      else expect(got, `${role} ${label} refused`).toMatchObject({ code: "42501" });
    };
    check("takes an unassigned lead", may(c.userId), out.take);
    check("assigns someone else", may(other), out.give);
    check("unassigns", may(null), out.unassign);
  });

  it("a branch manager never assigns a lead of a branch they do not hold", async () => {
    const c = ctx("branch_manager");
    expect(can(c, "write", "lead_assignment", B2, { subjectUserId: c.userId })).toBe(false);
    const out = await inRollback(c, async (tx) => ({
      assign: await attempt(tx, assign(seedLead(B2), seedUser("owner").id)),
      auto: await attempt(tx, sql`select app_lead_assign_round_robin(${seedLead(B2)}::uuid)`),
    }));
    expect(out.assign).toMatchObject({ code: "P0002" });
    expect(out.auto).toMatchObject({ code: "P0002" });
  });
});

// ===== Rollback ==================================================================================

describe("rollback of 0061 (drizzle/down/0061_lead_assigned_audit.sql)", () => {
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
  const CLEAR = `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY; DELETE FROM audit_log WHERE action = 'lead.assigned';`;
  const actions = async (tx: postgres.TransactionSql) =>
    (await tx<{ a: string }[]>`select pg_get_constraintdef(oid) as a from pg_constraint where conname = 'audit_log_action_check'`)[0].a;

  it("refuses while a lead.assigned entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR);
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'lead.assigned', 'student', ${seedLead(B1)})`;
      await tx.unsafe(ROLLBACK_0068); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, then 0061 (0067, 0064 and 0063 leave the audit action list alone)
      await tx.unsafe(DOWN_0061);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has lead.assigned entries; remove them by hand before rolling back 0061/);
  });

  it("restores 0060's (= 0059's) action list, and the up file restores 0061's", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR);
      const before = await actions(tx);
      await tx.unsafe(ROLLBACK_0068); // newest first, as `pnpm db:rollback` would: 0077, 0075, 0073, 0072, 0070, 0068, then 0061 (0067, 0064 and 0063 leave the audit action list alone)
      await tx.unsafe(DOWN_0061);
      const down = await actions(tx);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`); // reach the CHECK, not the tenant policy
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'lead.assigned', 'student', ${seedLead(B1)})`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(UP_0061);
      await tx.unsafe(REAPPLY_0068); // 0068, 0070, 0072, 0073, 0075, then 0077
      return { before, down, refused, up: await actions(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toContain("'lead.assigned'");
    expect(out.down).not.toContain("lead.assigned");
    expect(out.down).toContain("'lead.list_viewed'");
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.up).toEqual(out.before);
  });

  it("rolling back 0059 rolls 0061 back first (ROLLBACK_0059)", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'lead.assigned', 'student', ${seedLead(B1)})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(ROLLBACK_0059);
      return actions(tx);
    });
    if (out instanceof Error) throw out;
    expect(out).not.toContain("lead.");
  });
});
