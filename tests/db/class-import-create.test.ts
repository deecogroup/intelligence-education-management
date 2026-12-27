// createClass with the internal import labels (issue #177, ADR 0022 section 5) as the APP role under
// row-level security: a running class gets sessions only from its first planned day, numbered after the
// lessons already held, opens at once, carries the job label, and a label outside a committing job is
// refused. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createClass } from "@/features/classes/service";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const { rooms, teachers } = A.records.schedule;
const [starters] = A.records.courses;
const roomB1 = rooms.find((r) => r.branchId === B1 && r.capacity === 16)!;
const T = teachers[1];

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});
class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

async function committedJob(tx: Tx, c: StaffContext) {
  const [job] = await rows<{ id: string }>(
    tx,
    sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
        values (${A.id}, ${B1}, ${c.userId}, 'classes', 'imports/x', 'x.xlsx', '{a}', 1, 'validated') returning id`,
  );
  await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
  return job.id;
}
const input = (over: Record<string, unknown> = {}) => ({
  branchId: B1,
  courseId: starters.id,
  code: "NHAP-01",
  name: "Lớp nhập mẫu",
  startDate: "2020-01-06",
  slots: [{ weekday: 1, startTime: "03:00", endTime: "04:30" }],
  teacherId: T.id,
  roomId: roomB1.id,
  maxStudents: 10,
  minStudents: null,
  clashOverride: { reasonCode: "other" },
  ...over,
});

describe("createClass for a classes import", () => {
  it("plans from the first day on, numbers after the lessons held, opens the class and labels it", async () => {
    const c = ctx("branch_manager");
    await rolledBack(c, async (tx) => {
      const jobId = await committedJob(tx, c);
      const [{ d }] = await rows<{ d: string }>(tx, sql`select (current_date + 1)::text as d`);
      const r = await createClass({ tx }, c, input(), { importJobId: jobId, sessionsFrom: d, priorSessionCount: 4 });
      if (!r.ok) throw new Error(JSON.stringify(r));
      const [cls] = await rows<{ status: string; import_job_id: string; prior: number; from: string }>(
        tx,
        sql`select status, import_job_id::text, prior_session_count as prior, sessions_from::text as "from" from class where id = ${r.data.id}`,
      );
      expect(cls).toEqual({ status: "open", import_job_id: jobId, prior: 4, from: d });
      const sessions = await rows<{ seq: number; day: string }>(
        tx,
        sql`select sequence_no as seq, (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day from class_session where class_id = ${r.data.id} order by starts_at`,
      );
      expect(sessions.length).toBeGreaterThan(0);
      expect(sessions[0].seq).toBe(5);
      expect(sessions.every((s) => s.day >= d)).toBe(true);
      expect(sessions.map((s) => s.seq)).toEqual(sessions.map((_, i) => 5 + i));
    });
  });
  it("without the internal labels a class stays planned and unlabelled", async () => {
    const c = ctx("branch_manager");
    await rolledBack(c, async (tx) => {
      const r = await createClass({ tx }, c, input({ startDate: "2020-01-06" }));
      if (!r.ok) throw new Error(JSON.stringify(r));
      const [cls] = await rows<{ status: string; import_job_id: string | null; prior: number }>(
        tx,
        sql`select status, import_job_id, prior_session_count as prior from class where id = ${r.data.id}`,
      );
      expect(cls).toEqual({ status: "planned", import_job_id: null, prior: 0 });
    });
  });
  it("refuses a label outside the committing job", async () => {
    const c = ctx("branch_manager");
    await rolledBack(c, async (tx) => {
      const [job] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B1}, ${c.userId}, 'classes', 'imports/x', 'x.xlsx', '{a}', 1, 'validated') returning id`,
      );
      await expect(createClass({ tx }, c, input(), { importJobId: job.id, sessionsFrom: "2030-01-01", priorSessionCount: 1 })).rejects.toThrow();
    });
  });
});
