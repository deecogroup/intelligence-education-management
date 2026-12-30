// Owner audit log viewer (issue #180, migration 0110): the audit_log.viewed action (allowed by
// the CHECK, not restricted), the owner reading every entry of the tenant under the existing row
// security (audit_log_select AND audit_log_restricted_read; no new policy), and the rollback.
// Runs as the APP role (iem_app) in rolled-back transactions; the rollback case runs as the
// owner role, also rolled back. Nothing is committed.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { AUDIT_RESTRICTED_ACTIONS, AUDIT_RESTRICTED_CATEGORIES, auditActionCategory, writeAudit, type AuditAction } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0106, ROLLBACK_0106 } from "./rollback-0106";
import { CLEAR_0110, DOWN_0110, REAPPLY_0110, ROLLBACK_0110, UP_0110 } from "./rollback-0110";
import { REAPPLY_0113, ROLLBACK_0113 } from "./rollback-0113";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
/** The seed user's own branches (the owner is given every branch, as the app does). */
const ctx = (role: StaffRole): RequestContext => {
  const u = user(role);
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
};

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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

describe("audit_log.viewed (0110)", () => {
  it("is allowed by the database and not restricted; its filters are stored, the entry has no branch", async () => {
    expect(auditActionCategory("audit_log.viewed")).toBeNull();
    const mark = crypto.randomUUID();
    const got = await inRollback(ctx("owner"), async (tx) => {
      const [cat] = await rows<{ c: string | null }>(tx, sql`select app_audit_action_category('audit_log.viewed') as c`);
      await writeAudit(tx, {
        action: "audit_log.viewed",
        entityType: "tenant",
        entityId: mark,
        metadata: { userId: user("accountant").id, action: "payment.recorded", from: "2027-01-01", branchId: B1, paged: true },
      });
      const [row] = await rows<{ data: unknown; branch_id: string | null }>(
        tx,
        sql`select data, branch_id::text from audit_log where action = 'audit_log.viewed' and entity_id = ${mark}`,
      );
      return { category: cat.c, row };
    });
    expect(got).toEqual({
      category: null,
      row: {
        data: { userId: user("accountant").id, action: "payment.recorded", from: "2027-01-01", branchId: B1, paged: true },
        branch_id: null,
      },
    });
  });
});

describe("the owner reads every entry of the tenant (no new policy needed)", () => {
  it("reads restricted entries of every family at each branch and without a branch; a teacher reads none of them", async () => {
    // One action per restricted family.
    const byFamily = new Map<string, AuditAction>();
    for (const [action, family] of Object.entries(AUDIT_RESTRICTED_ACTIONS)) {
      if (!byFamily.has(family)) byFamily.set(family, action as AuditAction);
    }
    expect([...byFamily.keys()].sort()).toEqual([...AUDIT_RESTRICTED_CATEGORIES].sort());
    // The app's login cannot write support entries (0194); who reads them: tests/db/support-access.test.ts.
    byFamily.delete("support");
    const mark = crypto.randomUUID();
    const write = async (tx: Tx) => {
      for (const action of [...byFamily.values(), "audit_log.viewed" as const]) {
        for (const branchId of [B1, B2, null]) {
          await writeAudit(tx, { action, entityType: "tenant", entityId: mark, branchId });
        }
      }
    };
    const count = async (tx: Tx) =>
      (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where entity_id = ${mark}`))[0].n;
    const expected = (byFamily.size + 1) * 3;
    const owner = await inRollback(ctx("owner"), async (tx) => {
      await write(tx);
      return count(tx);
    });
    const teacher = await inRollback(ctx("teacher"), async (tx) => {
      await write(tx);
      return count(tx);
    });
    expect(owner).toBe(expected);
    // Only the three unrestricted audit_log.viewed entries.
    expect(teacher).toBe(3);
  });
});

describe("rollback of 0110 (drizzle/down/0110_audit_log_viewed.sql)", () => {
  class Done extends Error {}
  it("refuses while audit_log.viewed entries exist; restores 0106's list; the up file restores the action", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ action: boolean; older: boolean }[]>`
          select pg_get_constraintdef(oid) like '%''audit_log.viewed''%' as action,
                 pg_get_constraintdef(oid) like '%''leave.withdrawn''%' as older
            from pg_constraint where conname = 'audit_log_action_check'`
      )[0];
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // 0113 (#105), 0114 (#179), 0115 (#106) and 0116 (#173) are newer: off first (ROLLBACK_0113 runs ROLLBACK_0114, so ROLLBACK_0115 and ROLLBACK_0116, first), back on before ROLLBACK_0110 (which rolls it back again).
        await tx.unsafe(ROLLBACK_0113);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                 values (${A.id}, 'system', 'audit_log.viewed', 'tenant', ${A.id})`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0110))
          .then(() => "ran")
          .catch((e: Error) => (/remove them by hand before rolling back 0110/.test(e.message) ? "refused" : e.message));
        await tx.unsafe(CLEAR_0110);
        await tx.unsafe(DOWN_0110);
        const down = await state(tx);
        await tx.unsafe(UP_0110);
        const up = await state(tx);
        await tx.unsafe(REAPPLY_0113);
        await tx.unsafe(ROLLBACK_0110);
        await tx.unsafe(REAPPLY_0110);
        await tx.unsafe(ROLLBACK_0106);
        const at0105 = await state(tx);
        await tx.unsafe(REAPPLY_0106);
        out = { before, refused, down, up, at0105, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { action: true, older: true };
    expect(out).toEqual({
      before: on,
      refused: "refused",
      down: { action: false, older: true },
      up: on,
      at0105: { action: false, older: false },
      last: on,
    });
    expect(ROLLBACK_0110.startsWith(`${ROLLBACK_0113}\n`)).toBe(true);
    expect(REAPPLY_0110.endsWith(`\n${REAPPLY_0113}`)).toBe(true);
    expect(ROLLBACK_0106.startsWith(`${ROLLBACK_0110}\n`)).toBe(true);
    expect(REAPPLY_0106.endsWith(`\n${REAPPLY_0110}`)).toBe(true);
  });
});
