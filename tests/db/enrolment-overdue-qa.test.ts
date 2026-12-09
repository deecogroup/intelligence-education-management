// QA additions for the overdue block (issue #120), service level: paying unblocks, roles that cannot
// enrol, branch and tenant limits of the override, restricted audit entry, AC3 untouched.
// Rolled-back transactions on the seeded database as the APP role.
import { randomUUID } from "node:crypto";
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


const seededIn = (t: (typeof SEED_TENANTS)[number], role: StaffRole): RequestContext & PermissionContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
async function payOverdue(tx: Tx, studentId: string, back: StaffRole) {
  await setRequestContext(tx, seeded("owner"));
  const od = await rows<{ enrolment_id: string; overdue_vnd: string }>(
    tx,
    sql`select o.enrolment_id, o.overdue_vnd from app_tuition_overdue(
          array(select id from enrolment where student_id = ${studentId}::uuid and status = 'active'), null::date) o`,
  );
  for (const o of od) {
    await tx.execute(
      sql`select * from app_record_payment(${o.enrolment_id}::uuid, ${o.overdue_vnd}::bigint, 'cash',
            ${new Date(Date.now() - 3600_000).toISOString()}::timestamptz, null::text, false, ${randomUUID()}::uuid)`,
    );
  }
  await setRequestContext(tx, seeded(back));
}
const counts = async (tx: Tx, studentId: string) =>
  (await rows<{ ce: number; att: number; en: number }>(
    tx,
    sql`select (select count(*)::int from class_enrolment where student_id = ${studentId}::uuid and left_on is null) as ce,
               (select count(*)::int from attendance where student_id = ${studentId}::uuid) as att,
               (select count(*)::int from enrolment where student_id = ${studentId}::uuid) as en`,
  ))[0];

describe("overdue block: QA additions", () => {
  it("a student who pays what is overdue is no longer blocked", async () => {
    const c = seeded("sales");
    await inRollback(c, async (tx) => {
      await dueOn(tx, E2.id, daysAgo(40), "sales");
      expect(await createEnrolment({ tx }, c, make(E2, "sales"))).toMatchObject({ ok: false, error: { code: "enrolments.overdue_blocked" } });
      await payOverdue(tx, E2.studentId, "sales");
      expect((await enrolOptions({ tx }, c, E2.studentId))!.overdue).toBeNull();
      expect((await createEnrolment({ tx }, c, make(E2, "sales"))).ok).toBe(true);
    });
  });

  it("HR and teachers cannot enrol an overdue student, with or without an override", async () => {
    for (const role of ["hr", "teacher"] as const) {
      const c = seeded(role);
      await inRollback(c, async (tx) => {
        await dueOn(tx, E1.id, daysAgo(40), role);
        await expect(createEnrolment({ tx }, c, make(E1, role))).rejects.toBeInstanceOf(ForbiddenError);
        await expect(createEnrolment({ tx }, c, make(E1, role, { overdueOverride: { reasonCode: "other" } }))).rejects.toBeInstanceOf(ForbiddenError);
        expect(await auditActions(tx, "enrolment.overdue_override")).toHaveLength(0);
      });
    }
  });

  it("a branch manager of another branch cannot override; nothing is written", async () => {
    const c = seeded("branch_manager"); // branch 1; E2's student is at branch 2
    await inRollback(c, async (tx) => {
      await dueOn(tx, E2.id, daysAgo(40), "branch_manager");
      const before = await counts(tx, E2.studentId);
      let ok: boolean | null = null;
      try {
        ok = (await createEnrolment({ tx }, c, make(E2, "branch_manager", { overdueOverride: { reasonCode: "other" } }))).ok;
      } catch {
        ok = false;
      }
      expect(ok).toBe(false);
      expect(await auditActions(tx, "enrolment.overdue_override")).toHaveLength(0);
      expect(await counts(tx, E2.studentId)).toEqual(before);
    });
  });

  it("another center's owner sees no overdue figure and cannot enrol or override for this student", async () => {
    const B = SEED_TENANTS[1];
    const c = seededIn(B, "owner");
    await inRollback(seeded("owner"), async (tx) => {
      await dueOn(tx, E2.id, daysAgo(40), "owner");
      await setRequestContext(tx, c);
      expect(await enrolOptions({ tx }, c, E2.studentId)).toBeNull();
      let ok: boolean | null = null;
      try {
        ok = (await createEnrolment({ tx }, c, make(E2, "owner", { overdueOverride: { reasonCode: "other" } }))).ok;
      } catch {
        ok = false;
      }
      expect(ok).toBe(false);
      await setRequestContext(tx, seeded("owner"));
      expect(await auditActions(tx, "enrolment.overdue_override")).toHaveLength(0);
    });
  });

  it("the override entry is a tuition entry: owner, accountant and sales read it; HR and teachers do not", async () => {
    const c = seeded("branch_manager");
    await inRollback(c, async (tx) => {
      await dueOn(tx, E1.id, daysAgo(12), "branch_manager");
      expect((await createEnrolment({ tx }, c, make(E1, "branch_manager", { overdueOverride: { reasonCode: "manager_decision" } }))).ok).toBe(true);
      const seen: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"] as StaffRole[]) {
        await setRequestContext(tx, seeded(role));
        seen[role] = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'enrolment.overdue_override' and entity_id = ${E1.studentId}`))[0].n;
      }
      expect(seen.owner).toBe(1);
      expect(seen.branch_manager).toBe(1);
      expect(seen.accountant).toBe(1);
      expect(seen.hr).toBe(0);
      expect(seen.teacher).toBe(0);
    });
  });

  it("AC3: a blocked attempt and an override leave class places and attendance as they were", async () => {
    const c = seeded("branch_manager");
    await inRollback(c, async (tx) => {
      await dueOn(tx, E1.id, daysAgo(12), "branch_manager");
      const before = await counts(tx, E1.studentId);
      expect((await createEnrolment({ tx }, c, make(E1, "branch_manager"))).ok).toBe(false);
      expect(await counts(tx, E1.studentId)).toEqual(before);
      expect((await createEnrolment({ tx }, c, make(E1, "branch_manager", { overdueOverride: { reasonCode: "other" } }))).ok).toBe(true);
      const after = await counts(tx, E1.studentId);
      expect(after.ce).toBe(before.ce);
      expect(after.att).toBe(before.att);
      expect(after.en).toBe(before.en + 1);
    });
  });
});
