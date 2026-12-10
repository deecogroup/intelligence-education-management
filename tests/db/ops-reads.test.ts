// Operational reads of issue #183 (src/db/ops.ts): health, queue depth, failed-message counts.
// Runs as the APP role. Counts and ages only; the failed count is per tenant through RLS.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/db/client";
import { withSystemActor } from "@/db/tenant";
import {
  failedMessageCount,
  pingDatabase,
  queueSnapshot,
  workerHeartbeatAgeSeconds,
} from "@/db/ops";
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
    for (const j of snap.jobs)
      expect(Object.keys(j).sort()).toEqual(["count", "queue", "state"]);
    expect(
      snap.oldestPendingSeconds === null || snap.oldestPendingSeconds >= 0,
    ).toBe(true);
  });

  it("counts failed messages of one center only, inside the window only", async () => {
    const link = A.records.studentGuardians[0]!;
    const student = A.records.students.find((x) => x.id === link.studentId)!;
    const ids: string[] = [];
    try {
      const beforeA = await failedMessageCount(A.id, 60, app.db);
      const beforeB = await failedMessageCount(B.id, 60, app.db);
      for (let i = 0; i < 3; i++) {
        const r = (await withSystemActor(
          A.id,
          (tx) =>
            tx.execute(
              sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, status, last_error_code)
              values (${A.id}, ${student.branchId}, 'lesson_report_ready', 'student', ${student.id}, 'lesson_report', gen_random_uuid(), 'failed', 'internal_error')
              returning id`,
            ),
          app.db,
        )) as unknown as { id: string }[];
        ids.push(r[0]!.id);
      }
      expect(await failedMessageCount(A.id, 60, app.db)).toBe(beforeA + 3);
      // The other center's count does not change.
      expect(await failedMessageCount(B.id, 60, app.db)).toBe(beforeB);
      // Rows that were updated before the window starts are not counted (a zero-minute window).
      expect(await failedMessageCount(A.id, 0, app.db)).toBe(0);
    } finally {
      // The app role cannot delete messages: the owner role cleans up (system actor for RLS).
      const owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
      for (const id of ids)
        await withSystemActor(
          A.id,
          (tx) => tx.execute(sql`delete from message where id = ${id}`),
          owner.db,
        );
      await owner.close();
    }
  });
});
