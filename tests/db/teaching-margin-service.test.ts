// Teaching margin service (issue #159; ADR 0024; drizzle/0177): teachingMarginAccess, getOverviewMargin,
// buildMarginOverview and getReferralRewardMonths, as the APP role with the seed (pay: 2020-01 approved,
// 2020-02 drafts). Every case rolls back.
// * Who: the owner always; a branch manager or accountant only while reports.teaching_margin_roles names
//   the role; HR, sales and teachers never (ForbiddenError before any read).
// * Branches: an admitted manager reads only theirs; a branch outside the caller's is refused.
// * Figures: courses plus the "not split" line equal the branch totals; pay equals the pay report;
//   drafts are provisional and not deducted.
// * Referral rewards: by the local month of rewarded_at, per branch; a gift without a value is counted, not valued.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { buildMarginOverview } from "@/features/owner-overview/margin-model";
import {
  getMarginCourseNames,
  getOverviewMargin,
  teachingMarginAccess,
} from "@/features/owner-overview/margin-service";
import { getReferralRewardMonths } from "@/features/referrals/reward-months";
import { getPayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): StaffContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const SYSTEM: RequestContext = {
  actorType: "system",
  tenantId: A.id,
  userId: null,
  role: null,
  branchIds: [B1, B2],
};
const ROLES: StaffRole[] = [
  "owner",
  "branch_manager",
  "accountant",
  "hr",
  "sales",
  "teacher",
];

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(
  c: StaffContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) =>
  (await tx.execute(q)) as unknown as T[];
const showTo = (tx: Tx, roles: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'reports.teaching_margin_roles', ${JSON.stringify(roles)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
async function refused(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    if (e instanceof ForbiddenError) return true;
    throw e;
  }
}

describe("who reads the margin", () => {
  it.each([
    { shown: null, allowed: ["owner"] },
    { shown: [], allowed: ["owner"] },
    { shown: ["accountant"], allowed: ["owner", "accountant"] },
    { shown: ["branch_manager"], allowed: ["owner", "branch_manager"] },
    {
      shown: ["branch_manager", "accountant"],
      allowed: ["owner", "branch_manager", "accountant"],
    },
    { shown: ["branch_manager", "hr"], allowed: ["owner"] },
  ])("setting $shown: $allowed", async ({ shown, allowed }) => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      if (shown) await showTo(tx, shown);
      const out: Record<string, { access: boolean; denied: boolean }> = {};
      for (const role of ROLES) {
        const c = ctx(role);
        await setRequestContext(tx, c);
        const access = await teachingMarginAccess(tx, c);
        const denied = await refused(
          getOverviewMargin(tx, c, {
            branchIds: c.branchIds,
            month: "2020-02",
          }),
        );
        out[role] = { access, denied };
      }
      return out;
    });
    for (const role of ROLES) {
      const open = allowed.includes(role);
      expect(r[role], role).toEqual({ access: open, denied: !open });
    }
  });

  it("is refused before any figure is read for a role that never reads it, with no branch given either", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await showTo(tx, ["branch_manager", "accountant"]);
      const out: boolean[] = [];
      for (const role of ["hr", "sales", "teacher"] as StaffRole[]) {
        const c = ctx(role);
        await setRequestContext(tx, c);
        out.push(
          await refused(
            getOverviewMargin(tx, c, { branchIds: [], month: "2020-02" }),
          ),
        );
      }
      return out;
    });
    expect(r).toEqual([true, true, true]);
  });

  it("a system actor or a portal user has no access", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await showTo(tx, ["branch_manager", "accountant"]);
      await setRequestContext(tx, SYSTEM);
      return teachingMarginAccess(tx, {
        ...SYSTEM,
        actorType: "user",
      } as unknown as StaffContext);
    });
    expect(r).toBe(false);
  });
});

describe("branches", () => {
  it("an admitted manager reads their own branch only; another branch is refused; a filter never widens", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await showTo(tx, ["branch_manager", "accountant"]);
      const c = ctx("branch_manager");
      await setRequestContext(tx, c);
      const other = c.branchIds.includes(B1) ? B2 : B1;
      const own = await getOverviewMargin(tx, c, {
        branchIds: c.branchIds,
        month: "2020-02",
      });
      return {
        denied: await refused(
          getOverviewMargin(tx, c, { branchIds: [other], month: "2020-02" }),
        ),
        branches: [
          ...new Set([
            ...own.payCommission.pay.rows.map((x) => x.branchId),
            ...own.courseCosts.map((x) => x.branchId),
            ...own.messages.map((x) => x.branchId),
          ]),
        ],
        own: c.branchIds,
      };
    });
    expect(r.denied).toBe(true);
    for (const b of r.branches) expect(r.own).toContain(b);
  });
});

describe("figures", () => {
  it.each(["2020-01", "2020-02"])(
    "courses and the not-split line equal the branch totals, pay equals the pay report (%s)",
    async (month) => {
      const r = await inRollback(ctx("owner"), async (tx) => {
        const c = ctx("owner");
        const flows = await getOverviewMargin(tx, c, {
          branchIds: [B1, B2],
          month,
        });
        const names = await getMarginCourseNames(tx, flows, month);
        const branches = A.branches.map((b) => ({ id: b.id, name: b.name }));
        const o = buildMarginOverview({
          month,
          currentMonth: "2026-12",
          branches,
          flows,
          courseNames: names,
        });
        const report = await getPayCommissionReport(tx, c, {
          branchIds: [B1, B2],
          from: month,
          to: month,
        });
        return { o, report };
      });
      const m = r.o.months.find((x) => x.month === month)!;
      const sum = (
        k:
          "earnedVnd" | "payVnd" | "commissionVnd" | "messageVnd" | "marginVnd",
      ) => r.o.courses.reduce((n, x) => n + x[k], 0);
      for (const k of [
        "earnedVnd",
        "payVnd",
        "commissionVnd",
        "messageVnd",
        "marginVnd",
      ] as const)
        expect(sum(k), k).toBe(m.total[k]);
      expect(
        month === "2020-01" ? m.total.payVnd : m.total.pendingPayVnd,
      ).toBeGreaterThan(0);
      for (const b of [B1, B2]) {
        const cell = r.report.pay.rows.find(
          (x) => x.branchId === b && x.month === month,
        )!;
        expect(m.byBranch[b].payVnd).toBe(cell.approvedVnd);
        expect(m.byBranch[b].pendingPayVnd).toBe(cell.draftVnd);
      }
      expect(r.o.months).toHaveLength(13);
      expect(
        r.o.courses.filter((x) => x.courseId === null).length,
      ).toBeLessThanOrEqual(1);
      if (r.o.courses.some((x) => x.courseId === null))
        expect(r.o.courses.at(-1)!.courseId).toBeNull();
    },
  );

  it("draft pay is provisional and not deducted", async () => {
    const o = await inRollback(ctx("owner"), async (tx) => {
      const flows = await getOverviewMargin(tx, ctx("owner"), {
        branchIds: [B1, B2],
        month: "2020-02",
      });
      return buildMarginOverview({
        month: "2020-02",
        currentMonth: "2026-12",
        branches: A.branches.map((b) => ({ id: b.id, name: b.name })),
        flows,
        courseNames: new Map(),
      });
    });
    const m = o.months.find((x) => x.month === "2020-02")!.total;
    expect(m.reasons).toContain("pay_draft");
    expect(m.provisional).toBe(true);
    expect(m.pendingPayVnd).toBeGreaterThan(0);
    expect(m.payVnd).toBe(0);
  });

  it("a month with costs and no revenue has a negative margin", async () => {
    const o = await inRollback(ctx("owner"), async (tx) => {
      const flows = await getOverviewMargin(tx, ctx("owner"), {
        branchIds: [B1, B2],
        month: "2020-01",
      });
      return buildMarginOverview({
        month: "2020-01",
        currentMonth: "2026-12",
        branches: A.branches.map((b) => ({ id: b.id, name: b.name })),
        flows,
        courseNames: new Map(),
      });
    });
    const m = o.months.find((x) => x.month === "2020-01")!.total;
    if (m.earnedVnd < m.payVnd + m.commissionVnd + m.messageVnd)
      expect(m.marginVnd).toBeLessThan(0);
    expect(m.marginVnd).toBe(
      m.earnedVnd - m.payVnd - m.commissionVnd - m.messageVnd,
    );
  });
});

describe("getReferralRewardMonths", () => {
  const LEAD2 = A.records.growth.referrals.find((r) => r.branchId === B2)!;
  async function rewarded(tx: Tx, o: { discount?: number } = {}) {
    const phone =
      "09" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
    const [g] = await rows<{ id: string }>(
      tx,
      sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh mẫu (FAKE)', ${phone}) returning id`,
    );
    const sid = randomUUID();
    await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
      values (${sid}, ${A.id}, ${B2}, ${"GT-" + sid.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
    await tx.execute(
      sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${A.id}, ${sid}, ${g.id}, 'mother', true)`,
    );
    const course = A.records.courses.find((c) => c.branchIds.includes(B2))!;
    const enrol = async (studentId: string) => {
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B2}, ${studentId}, ${course.id}, '2027-03-01', ${course.sessionCount}) returning id`,
      );
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           select ${A.id}, ${B2}, ${e.id}, 1, f.fee_vnd, f.fee_vnd from enrolment x join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id where x.id = ${e.id}`);
      return e.id;
    };
    await enrol(sid);
    await tx.execute(
      sql`delete from referral where student_id = ${LEAD2.studentId}`,
    );
    await tx.execute(
      sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id) values (${A.id}, ${B2}, ${LEAD2.studentId}, ${g.id})`,
    );
    if (o.discount) {
      await setting(tx, "referrals.reward_kind", "discount");
      await setting(tx, "referrals.reward_discount_vnd", o.discount);
      await setting(tx, "referrals.reward_valid_days", 30);
    }
    const eid = await enrol(LEAD2.studentId);
    await tx.execute(
      sql`select payment_id from app_record_payment(${eid}::uuid, 1000000::bigint, 'cash', ${new Date(Date.now() - 60_000).toISOString()}::timestamptz, null::text, true, ${randomUUID()}::uuid)`,
    );
    await setRequestContext(tx, SYSTEM);
    await tx.execute(
      sql`select * from app_referral_reward_pending(100::integer)`,
    );
    await setRequestContext(tx, ctx("owner"));
    const [now] = await rows<{ m: string }>(
      tx,
      sql`select to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM') as m`,
    );
    return now.m;
  }

  it("counts a gift without a value but adds 0 to the amount", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const m = await rewarded(tx);
      return {
        m,
        out: await getReferralRewardMonths(tx, ctx("owner"), {
          branchIds: [B1, B2],
          from: m,
          to: m,
        }),
      };
    });
    expect(r.out.cells).toEqual([
      {
        month: r.m,
        branchId: B2,
        rewardCount: 1,
        rewardVnd: 0,
        unvaluedCount: 1,
      },
    ]);
  });

  it("sums the value of a discount reward, by the month it was given, only for the branches asked for", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const m = await rewarded(tx, { discount: 300_000 });
      return {
        m,
        b2: await getReferralRewardMonths(tx, ctx("owner"), {
          branchIds: [B2],
          from: m,
          to: m,
        }),
        b1: await getReferralRewardMonths(tx, ctx("owner"), {
          branchIds: [B1],
          from: m,
          to: m,
        }),
        none: await getReferralRewardMonths(tx, ctx("owner"), {
          branchIds: [],
          from: m,
          to: m,
        }),
      };
    });
    expect(r.b2.cells).toEqual([
      {
        month: r.m,
        branchId: B2,
        rewardCount: 1,
        rewardVnd: 300_000,
        unvaluedCount: 0,
      },
    ]);
    expect(r.b1.cells).toEqual([]);
    expect(r.none.cells).toEqual([]);
  });

  it("refuses HR, sales and teachers, and a branch outside the caller's", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: boolean[] = [];
      for (const role of ["hr", "sales", "teacher"] as StaffRole[]) {
        const c = ctx(role);
        await setRequestContext(tx, c);
        out.push(
          await refused(
            getReferralRewardMonths(tx, c, {
              branchIds: [],
              from: "2026-01",
              to: "2026-12",
            }),
          ),
        );
      }
      const m = ctx("branch_manager");
      await setRequestContext(tx, m);
      out.push(
        await refused(
          getReferralRewardMonths(tx, m, {
            branchIds: [m.branchIds.includes(B1) ? B2 : B1],
            from: "2026-01",
            to: "2026-12",
          }),
        ),
      );
      return out;
    });
    expect(r).toEqual([true, true, true, true]);
  });
});
