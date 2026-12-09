// auditPageView against the database (issue #314): a Server Action re-render is skipped only after
// an earlier view of the same record by the same actor inside the window. Runs as the app role
// in rolled-back transactions.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { auditPageView } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const owner = A.users.find((u) => u.role === "owner")!;
const other = A.users.find((u) => u.role === "branch_manager")!;
const [B1] = A.branches.map((b) => b.id);
const ctxOf = (u: typeof owner) => ({ tenantId: A.id, userId: u.id, role: u.role, branchIds: [B1] });

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(u: typeof owner, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withTenant(ctxOf(u), async (tx) => {
    await fn(tx);
    throw new Rollback();
  }, app.db).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}

const STUDENT = "00000000-0000-4000-8000-0000000314aa";
const entry = { action: "student.viewed", entityType: "student", entityId: STUDENT } as const;
const count = async (tx: Tx, who = owner.id) =>
  Number(((await tx.execute(sql`select count(*)::int as n from audit_log where action = 'student.viewed' and entity_id = ${STUDENT} and actor_user_id = ${who}`)) as unknown as { n: number }[])[0].n);

describe("auditPageView with a Server Action render (issue #314)", () => {
  it("records a render with a next-action header when the user never viewed the record", async () => {
    await inRollback(owner, async (tx) => {
      await auditPageView(tx, { serverAction: true }, entry);
      expect(await count(tx)).toBe(1);
    });
  });

  it("skips the action re-render after a view in the window", async () => {
    await inRollback(owner, async (tx) => {
      await auditPageView(tx, {}, entry);
      await auditPageView(tx, { serverAction: true }, entry);
      expect(await count(tx)).toBe(1);
    });
  });

  it("does not take another record's or another user's view as the excuse", async () => {
    await inRollback(owner, async (tx) => {
      await auditPageView(tx, {}, { ...entry, entityId: "00000000-0000-4000-8000-0000000314bb" });
      await auditPageView(tx, { serverAction: true }, entry);
      expect(await count(tx)).toBe(1);
    });
    await inRollback(other, async (tx) => {
      await tx.execute(sql`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id)
        values (${A.id}, 'user', ${owner.id}, 'student.viewed', 'student', ${STUDENT})`);
      await auditPageView(tx, { serverAction: true }, entry);
      expect(await count(tx, other.id)).toBe(1);
    });
  });

  it("writes when the only earlier view is older than the window", async () => {
    await inRollback(owner, async (tx) => {
      await tx.execute(sql`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id, occurred_at)
        values (${A.id}, 'user', ${owner.id}, 'student.viewed', 'student', ${STUDENT}, now() - interval '31 minutes')`);
      await auditPageView(tx, { serverAction: true }, entry);
      expect(await count(tx)).toBe(2);
    });
  });
});
