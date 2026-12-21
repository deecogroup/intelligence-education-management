// Demo-only data for manual discounts (#147), in the throwaway demo database only. The shared seed has no
// discount request, so Approvals (/staff/approvals) would be empty and no enrolment would show "Giá chờ duyệt".
// This script, run by the demo workflow before the crawl, uses the app's own services to make four fake
// requests at the first branch: one waiting (proposed by the branch manager; its enrolment shows the badge and
// the payment schedule flag), one approved for less than asked and one declined with a note (the owner decides), and a fourth that was closed
// because its enrolment ended (#489; the enrolment is set to finished, the database closes the request).
//
//   FEATURE_MANUAL_DISCOUNTS=on NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-manual-discounts.mts
//
// Refuses a database that is not on localhost. Generated seed data only. Needs four active enrolments with a
// list price at the first branch that have no request yet; run it again and it uses the next ones.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { auditClosedDiscountRequests, decideDiscount, proposeDiscount } from "../../src/features/manual-discounts/service";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("demo-manual-discounts: DATABASE_URL must be a localhost database");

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

  const candidates = await withTenant(
    owner,
    async (tx) =>
      (await tx.execute(sql`
        select e.id::text as id
          from enrolment e
          join enrolment_price p on p.tenant_id = e.tenant_id and p.enrolment_id = e.id
                                and p.revision = (select max(x.revision) from enrolment_price x where x.tenant_id = e.tenant_id and x.enrolment_id = e.id)
         where e.branch_id = ${b1} and e.status = 'active' and p.list_price_vnd is not null and p.agreed_price_vnd >= 1000000
           and not exists (select 1 from discount_request r where r.tenant_id = e.tenant_id and r.enrolment_id = e.id)
         order by e.created_at, e.id
         limit 4`)) as unknown as { id: string }[],
    db,
  );
  if (candidates.length < 4) throw new Error("demo-manual-discounts: needs four active enrolments with a price at the first branch");
  const [waiting, approved, declined, closed] = candidates.map((c) => c.id);

  const propose = (enrolmentId: string, amountVnd: number, reason: string) =>
    withTenant(
      manager,
      async (tx) => {
        const r = await proposeDiscount({ tx }, manager, { enrolmentId, amountVnd, reason });
        if (!r.ok) throw new Error(`demo-manual-discounts: ${r.error.code}`);
        return r.data.id;
      },
      db,
    );
  const decide = (id: string, body: { decision: "approved" | "declined"; amountVnd?: number; note?: string }) =>
    withTenant(
      owner,
      async (tx) => {
        const r = await decideDiscount({ tx }, owner, { id, version: 1, ...body });
        if (!r.ok) throw new Error(`demo-manual-discounts: ${r.error.code}`);
      },
      db,
    );

  await propose(waiting, 300_000, "Gia đình có hai con học cùng lúc (mẫu)");
  const second = await propose(approved, 400_000, "Học viên cũ quay lại học (mẫu)");
  const third = await propose(declined, 600_000, "Xin giảm thêm theo lời hứa của tư vấn (mẫu)");
  await propose(closed, 200_000, "Xin giảm trước khi học viên nghỉ (mẫu)");
  await decide(second, { decision: "approved", amountVnd: 250_000, note: "Duyệt thấp hơn mức đề xuất (mẫu)" });
  await decide(third, { decision: "declined", note: "Chưa có cơ sở để giảm thêm (mẫu)" });
  await withTenant(
    owner,
    async (tx) => {
      await tx.execute(sql`update enrolment set status = 'finished', end_date = current_date where id = ${closed}`);
      await auditClosedDiscountRequests(tx, [closed]);
    },
    db,
  );
  console.log("Manual discount demo data: one waiting, one approved for less, one declined and one closed request at the first branch.");
} finally {
  await close();
}
