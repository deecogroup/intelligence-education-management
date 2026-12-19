// Demo-only data for the owner's approvals inbox "Cần duyệt" (#163, #497), in the throwaway demo database only.
// The shared seed has one draft promotion and no waiting refund, pay statement or commission statement (it approves
// them so the tests and builds start clean), so /staff/approvals/m would not show every kind. This script, run by the
// demo workflow before the crawl, adds one of each missing kind next to the seed's draft promotion and the waiting
// discount of demo-manual-discounts.mts:
//   - a refund requested by the branch manager (through the app's own refund service),
//   - a pay statement: the seed's second payroll period goes "in review" (through the app's own status service), so its
//     draft statements wait for approval,
//   - a commission statement: a draft of a past month for the seeded salesperson, written the way the seed writes them,
//   - a promotion draft: the seed's draft promotion (checked; one is added when it is missing).
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-owner-approvals.mts
//
// Safe to run again (every step checks first). Refuses a database that is not on localhost. Generated seed data only;
// the shared seed and the tests are untouched. No schema change.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { setPayrollPeriodStatus } from "../../src/features/payroll/service";
import { createPromotion } from "../../src/features/promotions/service";
import { requestEnrolmentRefund } from "../../src/features/refunds/service";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("demo-owner-approvals: DATABASE_URL must be a localhost database");

/** Fixed key, so a second run replays the same refund request instead of filing another. */
const REFUND_KEY = "00000000-0000-4000-8163-000000000001";

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const [b1] = tenant.branches.map((b) => b.id);
  const person = (role: "owner" | "branch_manager") => {
    const u = tenant.users.find((x) => x.role === role)!;
    return { tenantId: tenant.id, userId: u.id, role, branchIds: role === "owner" ? tenant.branches.map((b) => b.id) : u.branchIds };
  };
  const owner = person("owner");
  const manager = person("branch_manager");
  const r = tenant.records;

  // 1. A waiting refund: a paid enrolment of the first branch, asked for by the branch manager.
  const paid = r.payments.find((p) => r.enrolments.find((e) => e.id === p.enrolmentId)?.branchId === b1);
  if (!paid) throw new Error("demo-owner-approvals: needs a paid enrolment at the first branch");
  const today = new Date().toISOString().slice(0, 10);
  const refund = await withTenant(
    manager,
    async (tx) =>
      requestEnrolmentRefund({ tx }, manager, {
        enrolmentId: paid.enrolmentId,
        amountVnd: 200_000,
        priceReleasedVnd: 0,
        sessionsReturned: null,
        endsEnrolment: false,
        effectiveOn: today,
        reason: "Gia đình xin hoàn một phần học phí vì chuyển nhà (mẫu)",
        idempotencyKey: REFUND_KEY,
      }),
    db,
  );
  if (!refund.ok) throw new Error(`demo-owner-approvals: refund ${refund.error.code}`);

  // 2. A waiting pay statement: the second seeded period (drafts, still open) goes to review.
  const period = r.pay.periods.find((p) => !p.approve)!;
  await withTenant(
    owner,
    async (tx) => {
      const [row] = (await tx.execute(sql`select version::int as version, status from payroll_period where id = ${period.id}::uuid`)) as unknown as { version: number; status: string }[];
      if (row.status !== "open") return;
      const done = await setPayrollPeriodStatus({ tx }, owner, { periodId: period.id, version: row.version, status: "in_review" });
      if (!done.ok) throw new Error(`demo-owner-approvals: pay period ${done.error.code}`);
    },
    db,
  );

  // 3. A waiting commission statement: a draft of a past month for the seeded salesperson (the seed's are approved).
  const stmt = r.growth.commissionStatements[0];
  await withTenant(
    owner,
    async (tx) => {
      await tx.execute(sql`
        insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month, status)
        values (${tenant.id}::uuid, ${stmt.branchId}::uuid, ${stmt.salesUserId}::uuid, '2020-02-01', 'draft')
        on conflict (tenant_id, branch_id, sales_user_id, period_month) do nothing`);
    },
    db,
  );

  // 4. A promotion draft: the seed has one at the first branch; add a second, by the branch manager, only if none waits.
  const drafts = await withTenant(
    owner,
    async (tx) => (await tx.execute(sql`select count(*)::int as n from promotion where status = 'draft'`)) as unknown as { n: number }[],
    db,
  );
  if (drafts[0].n === 0) {
    await withTenant(
      manager,
      async (tx) => {
        const c = await createPromotion({ tx }, manager, {
          name: "Giảm học phí mùa hè (Mẫu)",
          discountType: "percent",
          percentBp: 1000,
          allCourses: true,
          branchIds: [b1],
          validFrom: today,
        });
        if (!c.ok) throw new Error(`demo-owner-approvals: promotion ${c.error.code}`);
      },
      db,
    );
  }
  console.log("Owner approvals demo data: a waiting refund, pay statement, commission statement and promotion draft.");
} finally {
  await close();
}
