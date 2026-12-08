// A failing post-payment overdue sync never undoes the payment (issue #118 AC5, review follow-up).
// The sync's tenant advisory lock is held from another connection, so the sync in the payment's
// transaction hits lock_timeout; the payment row and its audit entry must still be there, and
// only the error class name is reported.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { withTenant } from "@/db/tenant";
import { runThenSyncOverdue } from "@/features/follow-ups/after-payment";
import { recordEnrolmentPayment } from "@/features/payments/service";
import { todayIn } from "@/lib/format/date";
import type { PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const manager = A.users.find((u) => u.role === "branch_manager")!;
const ctx: PermissionContext & { branchIds: string[] } = { tenantId: A.id, userId: manager.id, role: "branch_manager", branchIds: manager.branchIds };
const PAY = A.records.payments.find((p) => manager.branchIds.includes(p.branchId))!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}

describe("payment followed by a failing overdue sync", () => {
  it("keeps the payment and its audit entry, and logs the error class name only", async () => {
    // Another connection holds the tenant's sync lock until released.
    let release!: () => void;
    let locked!: () => void;
    const held = new Promise<void>((r) => (locked = r));
    const holder = withTenant(
      { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: ctx.branchIds },
      async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${"follow_up_overdue:" + A.id}, 0))`);
        locked();
        await new Promise<void>((r) => (release = r));
      },
      app.db,
    );
    await held;
    const onSyncError = vi.fn();
    const key = crypto.randomUUID();
    let seen: { payments: number; audits: number; ok: boolean } | undefined;
    try {
      await withTenant(
        ctx,
        async (tx: Tx) => {
          const result = await runThenSyncOverdue(
            { tx, request: {} as never },
            ctx,
            () => recordEnrolmentPayment({ tx }, ctx, { enrolmentId: PAY.enrolmentId, amountVnd: 100_000, method: "cash", paidOn: todayIn("Asia/Ho_Chi_Minh"), note: null, idempotencyKey: key }),
            { lockTimeout: "200ms", onSyncError },
          );
          const payments = (await tx.execute(sql`select id from payment where idempotency_key = ${key}`)) as unknown as { id: string }[];
          const audits = (await tx.execute(sql`select id from audit_log where entity_id = ${payments[0]?.id ?? null} and action = 'payment.recorded'`)) as unknown as unknown[];
          seen = { payments: payments.length, audits: audits.length, ok: result.ok };
          throw new Rollback(); // keep the test database clean
        },
        app.db,
      );
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      release();
      await holder;
    }
    expect(seen).toEqual({ ok: true, payments: 1, audits: expect.any(Number) });
    expect(seen!.audits).toBeGreaterThanOrEqual(1);
    expect(onSyncError).toHaveBeenCalledOnce();
    expect(onSyncError.mock.calls[0][0]).toMatch(/^[A-Za-z]*Error$/);
  });
});
