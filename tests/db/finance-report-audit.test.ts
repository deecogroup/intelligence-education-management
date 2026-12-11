// Finance report exports get their own audit action (issue #270 item 1,
// drizzle/0070_finance_report_audit.sql): finance_report.exported is in the database's action list,
// restricted as tuition, and the rollback of 0070 refuses while such entries exist and restores the
// previous action list and app_audit_action_category exactly. The report exports writing the new
// action (and not ledger.exported) are covered by tests/db/earned-outstanding-report.test.ts and
// tests/db/cash-report.test.ts. Runs against the seed (scripts/db/seed-data.mts); every case rolls back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { UserContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { ROLLBACK_0061 } from "./rollback-0061";
import { DOWN_0070, UP_0070 } from "./rollback-0070";
import { DOWN_0072, REAPPLY_0072, ROLLBACK_0072 } from "./rollback-0072";
import { DOWN_0075 } from "./rollback-0075";
import { DOWN_0077 } from "./rollback-0077";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const seedUser = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): UserContext => ({
  tenantId: A.id,
  userId: seedUser(role).id,
  role,
  branchIds: role === "owner" ? [B1, B2] : seedUser(role).branchIds,
});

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

describe("finance_report.exported audit action (0070)", () => {
  it("the database accepts it, as tuition; teacher and HR do not read it back, the accountant does", async () => {
    const metadata = { report: "cash_collected", month: "2026-01", toMonth: "2026-03", rows: 2, truncated: false, branchCount: 1 };
    const out = await inRollback(ctx("accountant"), async (tx) => {
      await writeAudit(tx, { action: "finance_report.exported", entityType: "branch", entityId: B1, branchId: B1, metadata });
      const count = async () =>
        (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'finance_report.exported' and entity_id = ${B1}`))[0].n;
      const seen: Record<string, number> = { accountant: await count() };
      for (const role of ["teacher", "hr"] as const) {
        await setRequestContext(tx, ctx(role));
        seen[role] = await count();
      }
      const [cat] = await rows<{ c: string | null; l: string | null }>(
        tx,
        sql`select app_audit_action_category('finance_report.exported') as c, app_audit_action_category('ledger.exported') as l`,
      );
      return { seen, cat };
    });
    expect(out.seen).toEqual({ accountant: 1, teacher: 0, hr: 0 });
    expect(out.cat).toEqual({ c: "tuition", l: "tuition" });
  });
});

// ===== Rollback ==================================================================================

describe("rollback of 0070 (drizzle/down/0070_finance_report_audit.sql)", () => {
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
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ check: string; fn: string; cat: string | null; ledger: string | null }[]>`
        select (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as check,
               (select pg_get_functiondef('app_audit_action_category(text)'::regprocedure)) as fn,
               app_audit_action_category('finance_report.exported') as cat,
               app_audit_action_category('ledger.exported') as ledger`
    )[0];

  it("refuses while a finance_report.exported entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'finance_report.exported', 'branch', ${B1})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(ROLLBACK_0072); // newest first: 0077 (students report, #169), 0075 (sales targets, #150), 0073 (stored overdue state, #257), 0072 (commission statements, #153), then 0070
      await tx.unsafe(DOWN_0070);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has finance_report.exported entries; remove them by hand before rolling back 0070/);
  });

  it("restores 0068's action list and category function, and the up file restores 0070's", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [DOWN_0077, DOWN_0075, DOWN_0072, DOWN_0070]);
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0072); // newest first: 0077, 0075, 0073, 0072 (restores 0070's list and function), then 0070
      const at0070 = await state(tx);
      await tx.unsafe(DOWN_0070);
      const down = await state(tx);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`); // reach the CHECK, not the tenant policy
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'finance_report.exported', 'branch', ${B1})`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(UP_0070);
      await tx.unsafe(REAPPLY_0072); // 0072, 0073, 0075, then 0077
      return { before, at0070, down, refused, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before.check).toContain("'finance_report.exported'");
    expect(out.before.cat).toBe("tuition");
    expect(out.at0070.check).toContain("'finance_report.exported'");
    expect(out.at0070.check).not.toContain("commission_statement");
    expect(out.at0070.fn).not.toContain("commission_statement");
    expect(out.at0070.cat).toBe("tuition");
    expect(out.down.check).not.toContain("finance_report.exported");
    expect(out.down.check).toContain("'lead.assigned'");
    expect(out.down.check).toContain("'renewal.contacted'");
    expect(out.down.fn).not.toContain("finance_report.exported");
    expect(out.down.fn).toContain("'renewal.contacted'");
    expect(out.down.cat).toBeNull();
    expect(out.down.ledger).toBe("tuition");
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.up).toEqual(out.before);
  });

  it("older chains roll 0073, 0072 and 0070 back first, clearing its entries (ROLLBACK_0061)", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B2}, 'system', 'finance_report.exported', 'branch', ${B2})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(ROLLBACK_0061);
      return state(tx);
    });
    if (out instanceof Error) throw out;
    expect(out.check).not.toContain("finance_report.exported");
    expect(out.check).not.toContain("lead.assigned");
    expect(out.check).not.toContain("renewal.");
    expect(out.cat).toBeNull();
  });
});
