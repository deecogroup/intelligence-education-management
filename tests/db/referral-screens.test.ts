// Referral rewards on the tasks screen and the notification bell (issue #149): the follow-up task list and the
// notification list read the reward task of a rewarded referral (who referred, the reward) under row security.
// Rolled-back transactions as the APP role on the seeded database; the reward job's SQL runs as the system actor.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { listMyNotifications } from "@/features/notifications/service";
import { listFollowUpTasks } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userOf = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => ({
  tenantId: A.id,
  userId: userOf(role).id,
  role,
  branchIds: role === "owner" ? [B1, B2] : userOf(role).branchIds,
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = userOf("sales").id;
const LEAD2 = A.records.growth.referrals.find((r) => r.branchId === B2)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});
class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    ctx("owner"),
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

describe("a rewarded referral on the tasks screen and in the bell", () => {
  async function rewarded(tx: Tx, kind: "gift" | "discount") {
    await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'referrals.reward_kind', ${JSON.stringify(kind)}::jsonb)
                         on conflict (tenant_id, key) do update set value = excluded.value`);
    const phone = "09" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
    const [g] = await rows<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh giới thiệu (FAKE)', ${phone}) returning id`);
    const sid = randomUUID();
    await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
      values (${sid}, ${A.id}, ${B2}, ${"GT-" + sid.slice(0, 8)}, 'enrolled', 'Anh chị mẫu (FAKE)', (current_date - interval '11 years')::date)`);
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${A.id}, ${sid}, ${g.id}, 'mother', true)`);
    const course = A.records.courses.find((c) => c.branchIds.includes(B2))!;
    const mk = async (studentId: string, salesperson: string | null) => {
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
            values (${A.id}, ${B2}, ${studentId}, ${course.id}, '2027-03-01', ${course.sessionCount}, ${salesperson}) returning id`,
      );
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           select ${A.id}, ${B2}, ${e.id}, 1, f.fee_vnd, f.fee_vnd from enrolment x join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id where x.id = ${e.id}`);
      return e.id;
    };
    await mk(sid, SALES);
    await tx.execute(sql`delete from referral where student_id = ${LEAD2.studentId}`);
    await tx.execute(sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id) values (${A.id}, ${B2}, ${LEAD2.studentId}, ${g.id})`);
    const e = await mk(LEAD2.studentId, null);
    await tx.execute(sql`select * from app_record_payment(${e}::uuid, 1000000::bigint, 'cash', ${new Date(Date.now() - 60_000).toISOString()}::timestamptz, null::text, true, ${randomUUID()}::uuid)`);
    await as(tx, SYSTEM);
    await tx.execute(sql`select * from app_referral_reward_pending(100::integer)`);
    await as(tx, ctx("owner"));
  }

  it("the assigned salesperson sees the reward task with the referrer and the voucher; so do notifications", async () => {
    await inRollback(async (tx) => {
      await rewarded(tx, "discount");
      await as(tx, ctx("sales"));
      const page = await listFollowUpTasks(tx, { branchIds: [B2], scope: "mine", status: "open" });
      const task = page.items.find((t) => t.kind === "referral");
      expect(task?.referral).toMatchObject({ referrerName: "Phụ huynh giới thiệu (FAKE)", rewardKind: "discount", rewardValueVnd: 200_000 });
      expect(task?.referral?.voucherCode).toMatch(/^GT-[0-9A-F]{10}$/);
      expect(task?.studentId).toBe(LEAD2.studentId);
      const n = await listMyNotifications(tx, ctx("sales"));
      const item = n.ok ? n.data.items.find((i) => i.kind === "referral.rewarded") : undefined;
      expect(item?.referral).toMatchObject({ referrerName: "Phụ huynh giới thiệu (FAKE)", rewardKind: "discount", rewardValueVnd: 200_000 });
      expect(JSON.stringify(item)).not.toContain(task!.referral!.voucherCode!);
    });
  });

  it("a gift task has no voucher; other task kinds carry referral: null", async () => {
    await inRollback(async (tx) => {
      await rewarded(tx, "gift");
      await as(tx, ctx("sales"));
      const page = await listFollowUpTasks(tx, { branchIds: [B2], scope: "mine", status: "open" });
      const task = page.items.find((t) => t.kind === "referral");
      expect(task?.referral).toMatchObject({ rewardKind: "gift", rewardValueVnd: null, voucherCode: null });
      expect(page.items.filter((t) => t.kind !== "referral").every((t) => t.referral === null)).toBe(true);
    });
  });

  it("HR and teachers see no referral task", async () => {
    await inRollback(async (tx) => {
      await rewarded(tx, "gift");
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, ctx(role));
        const page = await listFollowUpTasks(tx, { branchIds: [B1, B2], scope: "branch", status: "open" });
        expect(page.items.filter((t) => t.kind === "referral"), role).toEqual([]);
      }
    });
  });
});
