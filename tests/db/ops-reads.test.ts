// Operational reads of issue #183 (src/db/ops.ts): health, queue depth, failed-message counts.
// Runs as the APP role. Counts and ages only; the failed count is per tenant through RLS.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/db/client";
import { failedMessageCount, pingDatabase, queueSnapshot, workerHeartbeatAgeSeconds } from "@/db/ops";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
let app: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

describe("ops reads (#183)", () => {
  it("pings the database", async () => {
    expect(await pingDatabase(app.db)).toBe(true);
  });

  it("reads the worker heartbeat age as null or a non-negative number", async () => {
    const age = await workerHeartbeatAgeSeconds(app.db);
    expect(age === null || age >= 0).toBe(true);
  });

  it("reads the queue as counts and an age", async () => {
    const snap = await queueSnapshot(app.db);
    expect(Array.isArray(snap.jobs)).toBe(true);
    for (const j of snap.jobs) expect(Object.keys(j).sort()).toEqual(["count", "queue", "state"]);
    expect(snap.oldestPendingSeconds === null || snap.oldestPendingSeconds >= 0).toBe(true);
  });

  it("counts failed messages of one center only", async () => {
    for (const t of [A, B]) {
      const failedAll = await withTenant(
        { actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) },
        async (tx) => {
          const r = (await tx.execute(sql`select count(*)::int as n from message where status = 'failed'`)) as unknown as { n: number }[];
          return Number(r[0]!.n);
        },
        app.db,
      );
      const recent = await failedMessageCount(t.id, 60, app.db);
      expect(recent).toBeGreaterThanOrEqual(0);
      expect(recent).toBeLessThanOrEqual(failedAll);
    }
  });
});
