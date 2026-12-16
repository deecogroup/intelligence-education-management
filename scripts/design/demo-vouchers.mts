// Demo-only data for vouchers and gifts (#148), in the throwaway demo database only. The shared seed has no
// voucher and no gift, so Promotions > Vouchers (/staff/promotions/vouchers) would be empty and the gift
// card of an enrolment and the registration form would show none. This script, run by the demo workflow
// before the crawl, uses the app's own services as the owner to make four fake codes at the first branch
// (a percent code, an amount code with three uses, a code with its use taken by an enrolment, a withdrawn
// code) and records two gifts on the seed enrolment of the first branch (one handed over).
//
//   FEATURE_VOUCHERS=on NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-vouchers.mts
//
// Needs FEATURE_VOUCHERS=on (the demo workflow sets it for the whole job). Refuses a database that is not on localhost. Generated seed data only. Run it again and it adds more
// codes (codes carry a random suffix) and gifts.
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { createDb } from "../../src/db/client";
import { enrolment } from "../../src/db/schema";
import { withTenant } from "../../src/db/tenant";
import { createEnrolment } from "../../src/features/enrolments/service";
import { markGiftGiven, recordGift } from "../../src/features/vouchers/gifts";
import { createVouchers, withdrawVoucher } from "../../src/features/vouchers/service";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("demo-vouchers: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const [b1] = tenant.branches.map((b) => b.id);
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const suffix = randomUUID().slice(0, 4).toUpperCase();
  const course = tenant.records.courses.find((c) => c.branchIds.includes(b1))!;
  const lead = tenant.records.students.find((s) => s.branchId === b1 && s.status === "lead")!;

  await withTenant(
    ctx,
    async (tx) => {
      const [{ d: today }] = (await tx.execute(sql`select app_tenant_today()::text as d`)) as unknown as { d: string }[];
      const plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
      const make = async (codes: string[], body: { percentBp?: number; amountVnd?: number; usageLimit: number; days: number }) => {
        const r = await createVouchers({ tx }, ctx, {
          branchId: b1,
          codes,
          discountType: body.percentBp ? "percent" : "amount",
          percentBp: body.percentBp ?? null,
          amountVnd: body.amountVnd ?? null,
          expiresOn: plus(body.days),
          usageLimit: body.usageLimit,
        });
        if (!r.ok) throw new Error(`demo-vouchers: ${r.error.code}`);
        return r.data.voucherIds;
      };
      await make([`HE-MAU-${suffix}`], { percentBp: 1000, usageLimit: 1, days: 60 });
      await make([`CHAO-MAU-${suffix}`, `BAN-MAU-${suffix}`], { amountVnd: 200_000, usageLimit: 3, days: 90 });
      const [used] = await make([`DA-DUNG-${suffix}`], { amountVnd: 100_000, usageLimit: 1, days: 30 });
      const [gone] = await make([`NGUNG-${suffix}`], { percentBp: 500, usageLimit: 1, days: 30 });
      const withdrawn = await withdrawVoucher({ tx }, ctx, { voucherId: gone, version: 1 });
      if (!withdrawn.ok) throw new Error(`demo-vouchers: ${withdrawn.error.code}`);

      // One enrolment of a seed lead uses the "used" code, so the list shows a used-up code and the enrolment
      // page shows a voucher line next to its gift.
      const [code] = (await tx.execute(sql`select code from voucher where id = ${used}`)) as unknown as { code: string }[];
      const [fee] = (await tx.execute(sql`select fee_vnd::int as fee from course_fee where course_id = ${course.id} and branch_id = ${b1}`)) as unknown as { fee: number }[];
      const enrolled = await createEnrolment({ tx }, ctx, {
        studentId: lead.id,
        courseId: course.id,
        startDate: today,
        salespersonUserId: "",
        voucherCodes: [code.code],
        expectedAgreedPriceVnd: fee.fee - 100_000,
        overrideDuplicate: true,
      });
      if (!enrolled.ok) throw new Error(`demo-vouchers: enrolment ${enrolled.error.code}`);
      const first = await recordGift({ tx }, ctx, { enrolmentId: enrolled.data.id, description: "Sách giáo trình (mẫu)", valueVnd: 150_000 });
      const second = await recordGift({ tx }, ctx, { enrolmentId: enrolled.data.id, description: "Balo (mẫu)" });
      if (!first.ok || !second.ok) throw new Error("demo-vouchers: gift");
      const [g] = (await tx.execute(sql`select version from enrolment_gift where id = ${first.data.giftId}`)) as unknown as { version: number }[];
      const given = await markGiftGiven({ tx }, ctx, { giftId: first.data.giftId, version: g.version });
      if (!given.ok) throw new Error("demo-vouchers: given");
      const [e] = await tx.select({ studentId: enrolment.studentId }).from(enrolment).where(eq(enrolment.id, enrolled.data.id));
      console.log(`Voucher demo data: 5 codes at the first branch, one enrolment (student ${e.studentId}) with a voucher line and two gifts.`);
    },
    db,
  );
} finally {
  await close();
}
