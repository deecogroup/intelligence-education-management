// Demo-only data for the owner's "Hiệu quả kinh doanh > Chi phí và lãi gộp" screen (#159), in the throwaway demo database only.
// The shared seed has pay statements only in 2020, so the page would show revenue and no costs. This builds the pay statements of
// the previous month from the class sessions the seed has (approved, so they are deducted) and of the current month (drafts, so the
// "Tạm tính" notice and "Chưa trừ" show), adds the per-lesson rates it needs. Generated, obviously fake data only.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-costs-margin-data.mts
//
// Needs DATABASE_URL and DATABASE_OWNER_URL on localhost. Safe to run again (does nothing when the demo periods exist).
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const ownerUrl = process.env.DATABASE_OWNER_URL ?? "";
const appUrl = process.env.DATABASE_URL ?? "";
for (const [name, value] of [["DATABASE_OWNER_URL", ownerUrl], ["DATABASE_URL", appUrl]] as const) {
  let host = "";
  try {
    host = new URL(value).hostname;
  } catch {
    // Falls through to the refusal below.
  }
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error(`demo-costs-margin-data: ${name} must be a localhost database`);
}

const { db: app, close: closeApp } = createDb(appUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const branches = tenant.branches.map((b) => b.id);
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: branches };
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  const pad = (n: number) => String(n).padStart(2, "0");
  const last = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const prev = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
  const span = (yy: number, mm: number) => [`${yy}-${pad(mm)}-01`, `${yy}-${pad(mm)}-${last(yy, mm)}`] as const;
  await withTenant(
    ctx,
    async (tx) => {
      const rows = async <T,>(q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
      // A per-lesson rate for every teacher and branch that has none (the shared seed has no rates), so lessons are priced and statements can be approved.
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from, created_by)
        select tb.tenant_id, tb.branch_id, tb.teacher_id, 'per_session', 300000 + 10000 * (row_number() over (order by tb.teacher_id, tb.branch_id) % 5), date '2020-01-01', ${owner.id}
          from teacher_branch tb where tb.tenant_id = ${tenant.id}
           and not exists (select 1 from pay_rate r where r.tenant_id = tb.tenant_id and r.teacher_id = tb.teacher_id and r.branch_id = tb.branch_id)`);
      for (const [yy, mm, approve] of [[prev.y, prev.m, true], [y, m, false]] as const) {
        const [from, to] = span(yy, mm);
        const [have] = await rows<{ n: number }>(sql`select count(*)::int as n from payroll_period where tenant_id = ${tenant.id} and starts_on <= ${to}::date and ends_on >= ${from}::date`);
        if (have.n > 0) {
          console.log(`demo-costs-margin-data: a pay period already covers ${from}, skipped`);
          continue;
        }
        const [period] = await rows<{ id: string }>(sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${tenant.id}, ${from}::date, ${to}::date) returning id`);
        await tx.execute(sql`select * from app_pay_build_statements(${period.id}::uuid, null::uuid)`);
        if (approve) {
          // A statement with a lesson that has no rate cannot be approved; it stays a draft (so the month also shows "Chưa trừ").
          await tx.execute(sql`update pay_statement s set status = 'approved', version = version + 1
            where s.period_id = ${period.id}
              and not exists (select 1 from pay_statement_line l where l.statement_id = s.id and l.kind = 'session' and l.amount_vnd is null)`);
          const [left] = await rows<{ n: number }>(sql`select count(*)::int as n from pay_statement where period_id = ${period.id} and status <> 'approved'`);
          if (left.n === 0) {
            await tx.execute(sql`update payroll_period set status = 'in_review', version = version + 1 where id = ${period.id}`);
            await tx.execute(sql`update payroll_period set status = 'approved', version = version + 1 where id = ${period.id}`);
          }
          console.log(`demo-costs-margin-data: ${from}: ${left.n} statement(s) left as drafts`);
        }
      }
    },
    app,
  );
  console.log("demo-costs-margin-data: pay periods added (previous month approved, current month draft)");
} finally {
  await closeApp();
}
