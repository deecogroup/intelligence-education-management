// The enrol service and the overdue block (issue #120): block, override, forbidden, setting off,
// against the seeded database as the APP role. Every test runs in a rolled-back transaction.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createEnrolment, enrolOptions } from "@/features/enrolments/service";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const seeded = (role: StaffRole): RequestContext & PermissionContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
// E1 at branch 1 (branch manager's), E2 at branch 2 (sales'): both have an unpaid second instalment.
const E1 = rec.enrolments.find((e) => e.id === rec.payments.find((p) => p.branchId === B1)!.enrolmentId)!;
const E2 = rec.enrolments.find((e) => e.id === rec.payments.find((p) => p.branchId === B2)!.enrolmentId)!;
const otherCourse = (e: { branchId: string; courseId: string }) => rec.courses.find((c) => c.branchIds.includes(e.branchId) && c.id !== e.courseId && c.feeVnd)!;
// A lead has no enrolments, so nothing is overdue for them (the seed leaves some instalments overdue).
const LEAD1 = rec.students.find((x) => x.branchId === B1 && x.status === "lead")!;
const LEAD2 = rec.students.find((x) => x.branchId === B2 && x.status === "lead")!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const daysAgo = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(c: RequestContext, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withTenant(
    c,
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}
type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];

/** Moves the last unpaid instalment of an enrolment to `due` (as the owner), then back to `role`. */
async function dueOn(tx: Tx, enrolmentId: string, due: string, back: StaffRole) {
  await setRequestContext(tx, seeded("owner"));
  const items = await rows<{ id: string; amount_vnd: string; due_date: string }>(
    tx,
    sql`select id, amount_vnd, due_date::text from payment_schedule where enrolment_id = ${enrolmentId} and status = 'due' order by sequence`,
  );
  const { s } = (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`))[0];
  const body = items.map((x, i) => ({ id: x.id, dueDate: i === items.length - 1 ? due : x.due_date, amountVnd: Number(x.amount_vnd) }));
  await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
  await setRequestContext(tx, seeded(back));
}
const setBlock = (tx: Tx, value: boolean) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const auditActions = (tx: Tx, action: string) =>
  rows<{ data: Record<string, unknown>; branch_id: string | null }>(tx, sql`select data, branch_id from audit_log where action = ${action} and entity_id in (${E1.studentId}, ${E2.studentId}, ${LEAD1.id}) order by occurred_at`);

const make = (e: { studentId: string; branchId: string; courseId: string }, role: StaffRole, over: Record<string, unknown> = {}) => ({
  studentId: e.studentId,
  courseId: otherCourse(e).id,
  startDate: TODAY,
  salespersonUserId: role === "sales" ? user("sales").id : "",
  ...over,
});

describe("enrolOptions with overdue tuition", () => {
  it("shows the overdue figures and who may override; null when nothing is overdue or the setting is off", async () => {
    const c = seeded("sales");
    await inRollback(c, async (tx) => {
      expect((await enrolOptions({ tx }, c, LEAD2.id))!.overdue).toBeNull();
      await dueOn(tx, E2.id, daysAgo(40), "sales");
      const o = (await enrolOptions({ tx }, c, E2.studentId))!;
      expect(o.overdue).toMatchObject({ overdueSince: daysAgo(40), overdueCount: 1 });
      expect(o.overdue!.overdueVnd).toBeGreaterThan(0);
      expect(o.canOverrideOverdue).toBe(false);
      await setRequestContext(tx, seeded("owner"));
      await setBlock(tx, false);
      await setRequestContext(tx, c);
      expect((await enrolOptions({ tx }, c, E2.studentId))!.overdue).toBeNull();
    });
    const bm = seeded("branch_manager");
    await inRollback(bm, async (tx) => {
      await dueOn(tx, E1.id, daysAgo(10), "branch_manager");
      const o = (await enrolOptions({ tx }, bm, E1.studentId))!;
      expect(o.overdue).not.toBeNull();
      expect(o.canOverrideOverdue).toBe(true);
    });
  });
});

describe("createEnrolment with overdue tuition", () => {
  it("blocks sales with the amount, and writes nothing", async () => {
    const c = seeded("sales");
    await inRollback(c, async (tx) => {
      await dueOn(tx, E2.id, daysAgo(40), "sales");
      const r = await createEnrolment({ tx }, c, make(E2, "sales"));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.overdue_blocked", meta: { overdueSince: daysAgo(40), overdueCount: 1, canOverride: 0 } } });
      expect(typeof (r as unknown as { error: { meta: { overdueVnd: number } } }).error.meta.overdueVnd).toBe("number");
      expect(await auditActions(tx, "enrolment.overdue_override")).toHaveLength(0);
    });
  });

  it("refuses an override from sales with a ForbiddenError (handleStaffAction audits it as permission.denied) and writes no override entry", async () => {
    const c = seeded("sales");
    await inRollback(c, async (tx) => {
      await dueOn(tx, E2.id, daysAgo(40), "sales");
      const err = await createEnrolment({ tx }, c, make(E2, "sales", { overdueOverride: { reasonCode: "other" } })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ForbiddenError);
      // What the audit entry is built from: the permission key, the student and the branch.
      expect(err).toMatchObject({ permission: "overdue_override.write", resource: "overdue_override", branchId: E2.branchId, entity: { type: "student", id: E2.studentId } });
      expect(await auditActions(tx, "enrolment.overdue_override")).toHaveLength(0);
    });
  });

  it("lets a branch manager and the owner go ahead with a reason: override entry first, enrolment.created flags it", async () => {
    for (const [role, e] of [["branch_manager", E1], ["owner", E2]] as const) {
      const c = seeded(role);
      await inRollback(c, async (tx) => {
        await dueOn(tx, e.id, daysAgo(12), role);
        const blocked = await createEnrolment({ tx }, c, make(e, role));
        expect(blocked).toMatchObject({ ok: false, error: { code: "enrolments.overdue_blocked", meta: { canOverride: 1 } } });
        const r = await createEnrolment({ tx }, c, make(e, role, { overdueOverride: { reasonCode: "payment_promised" } }));
        expect(r.ok).toBe(true);
        const ov = await auditActions(tx, "enrolment.overdue_override");
        expect(ov).toHaveLength(1);
        expect(ov[0].branch_id).toBe(e.branchId);
        expect(ov[0].data).toMatchObject({ courseId: otherCourse(e).id, reasonCode: "payment_promised", overdueCount: 1, overdueSince: daysAgo(12) });
        const created = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.created' and entity_id = ${(r as { data: { id: string } }).data.id}`);
        expect(created[0].data.overdueOverridden).toBe(true);
      });
    }
  });

  it("answers enrolments.overdue_setting_invalid, not a 500, when the stored setting is malformed (22023 from the guard)", async () => {
    const c = seeded("sales");
    await inRollback(c, async (tx) => {
      await setRequestContext(tx, seeded("owner"));
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', '"yes"'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await setRequestContext(tx, c);
      // The lead has nothing overdue, so the service reaches the insert and the guard's reader raises.
      const r = await createEnrolment({ tx }, c, make({ studentId: LEAD2.id, branchId: B2, courseId: "" }, "sales"));
      expect(r).toMatchObject({ ok: false, error: { code: "enrolments.overdue_setting_invalid" } });
    });
  });

  it("needs a valid reason code (validation)", async () => {
    const c = seeded("branch_manager");
    await inRollback(c, async (tx) => {
      await dueOn(tx, E1.id, daysAgo(12), "branch_manager");
      const r = await createEnrolment({ tx }, c, make(E1, "branch_manager", { overdueOverride: { reasonCode: "because" } }));
      expect(r).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("ignores an override when nothing is overdue (no entry) and does not block", async () => {
    const c = seeded("branch_manager");
    await inRollback(c, async (tx) => {
      const r = await createEnrolment({ tx }, c, make({ studentId: LEAD1.id, branchId: B1, courseId: "" }, "branch_manager", { overdueOverride: { reasonCode: "other" } }));
      expect(r.ok).toBe(true);
      expect(await auditActions(tx, "enrolment.overdue_override")).toHaveLength(0);
      const created = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.created' and entity_id = ${(r as { data: { id: string } }).data.id}`);
      expect(created[0].data.overdueOverridden).toBe(false);
    });
  });

  it("does not block when the tenant setting is off", async () => {
    const c = seeded("sales");
    await inRollback(c, async (tx) => {
      await dueOn(tx, E2.id, daysAgo(40), "sales");
      await setRequestContext(tx, seeded("owner"));
      await setBlock(tx, false);
      await setRequestContext(tx, c);
      expect((await createEnrolment({ tx }, c, make(E2, "sales"))).ok).toBe(true);
    });
  });

  it("other roles still cannot enrol at all", async () => {
    const c = seeded("accountant");
    await inRollback(c, async (tx) => {
      await expect(createEnrolment({ tx }, c, make(E1, "accountant"))).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

});
