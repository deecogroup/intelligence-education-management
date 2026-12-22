// Demo-only data for the owner's "Hiệu quả kinh doanh > Học viên và tăng trưởng" screen (#157), in the throwaway demo
// database only. The shared seed has no history: its students and leads all sit in the current month, so the 12-month trend,
// the renewal rate, the length of stay, the leavers by reason, the leads by source and the sales against target would be
// near empty. This adds, for the demo center's two branches and the last 13 months: students with courses that start and
// end through the year, renewals that ended renewed, lost or still open, leavers with reasons, leads by source (some enrolled,
// some lost), a monthly sales target per branch (the second branch has none in the current month, so "Chưa đặt chỉ tiêu"
// shows) and payments, so the sales dashboard's revenue has history too. Generated, obviously fake data only (codes DM157-…).
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-owner-overview.mts
//
// Needs DATABASE_URL and DATABASE_OWNER_URL (the table owner: it dates rows the app role cannot, in one transaction that
// switches the lead triggers off and on again). Safe to run again (it does nothing when DM157 students exist). Refuses a
// database that is not on localhost.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withSystemActor } from "../../src/db/tenant";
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
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error(`demo-owner-overview: ${name} must be a localhost database`);
}

const addMonths = (y: number, m: number, n: number) => {
  const i = y * 12 + (m - 1) + n;
  return { y: Math.floor(i / 12), m: (i % 12) + 1 };
};
const iso = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const SOURCES = ["facebook", "walk_in", "zalo", "referral", "website", null] as const;
// Of every 20 leads of a branch-month: 6 facebook, 4 walk in, 4 zalo, 3 referral, 2 website, 1 without a source.
const SOURCE_PLAN = [0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 4, 4, 5];
const REASONS = ["moved", "price", "schedule", "unhappy", "finished", null, "moved", "price"] as const;

const { db: owner, close: closeOwner } = createDb(ownerUrl, { max: 1 });
const { db: app, close: closeApp } = createDb(appUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const branches = tenant.branches.map((b) => b.id);
  const ownerUser = tenant.users.find((u) => u.role === "owner")!;
  const sales = tenant.users.find((u) => u.role === "sales")!;
  const manager = tenant.users.find((u) => u.role === "branch_manager")!;
  const salesOf = [manager.id, sales.id];
  const course = tenant.records.courses.find((c) => c.billingUnit === "sessions" && branches.every((b) => c.branchIds.includes(b)))!;
  const ctx = { tenantId: tenant.id, userId: ownerUser.id, role: "owner" as const, branchIds: branches };
  const today = new Date();
  const cur = { y: today.getUTCFullYear(), m: today.getUTCMonth() + 1 };

  await withTenant(
    ctx,
    async (tx) => {
      const rows = async <T,>(q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
      const [already] = await rows<{ n: number }>(sql`select count(*)::int as n from student where tenant_id = ${tenant.id} and student_code like 'DM157-%'`);
      if (already.n > 0) {
        console.log("demo-owner-overview: already added, nothing to do");
        return;
      }
      await tx.execute(sql`alter table lead disable trigger lead_stamp`);
      await tx.execute(sql`alter table lead disable trigger lead_guard`);
      let seq = 0;
      const student = async (branchId: string, status = "enrolled") => {
        const code = `DM157-${String(++seq).padStart(4, "0")}`;
        const [s] = await rows<{ id: string }>(sql`insert into student (tenant_id, branch_id, student_code, full_name, status) values (${tenant.id}, ${branchId}, ${code}, ${`Học viên mẫu ${code}`}, ${status}) returning id`);
        return s.id;
      };
      const enrolment = async (branchId: string, studentId: string, start: string, end: string, salesUserId: string) => {
        const [e] = await rows<{ id: string }>(
          sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, salesperson_user_id) values (${tenant.id}, ${branchId}, ${studentId}, ${course.id}, ${start}::date, ${end}::date, 40, ${salesUserId}) returning id`,
        );
        await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                             values (${tenant.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${course.id} and f.branch_id = ${branchId}), 6000000, ${ownerUser.id})`);
        return e.id;
      };
      const todayIso = today.toISOString().slice(0, 10);
      // A payment is never dated in the future: the stamp is 09:00 local (+07:00) on its day, but never later than
      // a few minutes before now (between 00:00 and 02:00 UTC, 09:00 +07:00 of today's UTC date is still ahead).
      const latestPaidAt = today.getTime() - 5 * 60_000;
      const pay = (enrolmentId: string, amount: number, date: string) => {
        const wanted = Date.parse(`${date > todayIso ? todayIso : date}T09:00:00+07:00`);
        const paidAt = new Date(Math.min(wanted, latestPaidAt)).toISOString();
        return tx.execute(sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${paidAt}::timestamptz, 'Học phí mẫu (demo)', false, ${randomUUID()}::uuid)`);
      };

      for (let back = 12; back >= 0; back--) {
        const start = addMonths(cur.y, cur.m, -back);
        for (const [bi, branchId] of branches.entries()) {
          // Students whose first course starts this month: 5-8 at the first branch, 3-5 at the second.
          const n = bi === 0 ? 5 + (back % 4) : 3 + (back % 3);
          for (let i = 0; i < n; i++) {
            const studentId = await student(branchId);
            const first = iso(start.y, start.m, 3 + ((i * 3) % 24));
            const endMonth = addMonths(start.y, start.m, 5);
            const firstEnd = iso(endMonth.y, endMonth.m, 20);
            const e1 = await enrolment(branchId, studentId, first, firstEnd, salesOf[bi]);
            await pay(e1, 3_000_000, first);
            const left = i % 9 === 4 && back >= 2;
            const ends = endMonth.y * 12 + endMonth.m <= cur.y * 12 + cur.m;
            if (left) {
              // Left three months after starting, with a reason; the course itself had not ended.
              const when = addMonths(start.y, start.m, 3);
              await tx.execute(sql`update student set status = 'left', leaving_reason = ${REASONS[(back + i + bi) % REASONS.length]} where id = ${studentId}::uuid`);
              await tx.execute(sql`update student_leaving set left_at = ${`${iso(when.y, when.m, 12)}T05:00:00Z`}::timestamptz where student_id = ${studentId}::uuid`);
              continue;
            }
            if (!ends) continue;
            // The course ended: it came up for renewal two weeks before.
            await tx.execute(sql`insert into renewal (tenant_id, branch_id, enrolment_id, student_id, due_on, due_reason, status, salesperson_user_id)
                                 values (${tenant.id}, ${branchId}, ${e1}, ${studentId}, ${iso(endMonth.y, endMonth.m, 6)}::date, 'days_before_end', 'due', ${salesOf[bi]})`);
            const outcome = (i + back) % 5;
            const recent = endMonth.y * 12 + endMonth.m >= cur.y * 12 + cur.m - 1;
            if (outcome <= 2 || (recent && outcome === 4)) {
              // Renewed: a new course from the day after (the match marks the renewal renewed when the transaction ends).
              if (outcome <= 2) {
                const s2 = addMonths(endMonth.y, endMonth.m, 0);
                const next = iso(s2.y, s2.m, 22);
                const e2 = await enrolment(branchId, studentId, next, iso(addMonths(s2.y, s2.m, 5).y, addMonths(s2.y, s2.m, 5).m, 20), salesOf[bi]);
                await pay(e2, 3_000_000, next);
              }
            } else if (outcome === 3) {
              await tx.execute(sql`update renewal set status = 'lost', lost_reason = ${["price", "schedule", "moved", "unhappy"][(back + i) % 4]}, lost_at = now(), lost_by = ${ownerUser.id} where enrolment_id = ${e1}::uuid`);
            }
            // outcome 4 in an old month: stays "due" and is closed by the renewal job in a real center; here it stays open only when recent.
            if (outcome === 4 && !recent) await tx.execute(sql`update renewal set status = 'lost', lost_reason = 'other', lost_note = 'Không liên lạc được (mẫu)', lost_at = now(), lost_by = ${ownerUser.id} where enrolment_id = ${e1}::uuid`);
          }

          // Leads created this month, by source, with their stage.
          for (let i = 0; i < 20 - (back % 5) - (bi === 1 ? 6 : 0); i++) {
            const key = SOURCES[SOURCE_PLAN[i % SOURCE_PLAN.length]];
            const studentId = await student(branchId, "lead");
            const source = key ? (await rows<{ id: string }>(sql`select id from lead_source where tenant_id = ${tenant.id} and system_key = ${key}`))[0].id : null;
            const stage = i % 4 === 0 ? "enrolled" : i % 7 === 1 ? "lost" : (["enquiry", "trial", "trial_done", "placement_test"] as const)[i % 4];
            const created = `${iso(start.y, start.m, 1 + ((i * 5) % 27))}T03:00:00Z`;
            await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, stage, lead_source_id, lost_reason, created_at, stage_changed_at, assigned_user_id)
                                 values (${tenant.id}, ${studentId}, ${branchId}, ${stage}, ${source}, ${stage === "lost" ? "price" : null}, ${created}::timestamptz, ${created}::timestamptz, ${salesOf[bi]})`);
          }

          // The monthly revenue target of the branch; the second branch sets none for the current month.
          if (!(bi === 1 && back === 0)) {
            const target = bi === 0 ? 45_000_000 + Math.floor((12 - back) / 3) * 3_000_000 : 22_000_000;
            await tx.execute(sql`insert into sales_target (tenant_id, branch_id, month, revenue_target_vnd, updated_by) values (${tenant.id}, ${branchId}, ${iso(start.y, start.m, 1)}::date, ${target}, ${ownerUser.id}) on conflict do nothing`);
          }
        }
      }
      // The shared seed sets a target for both branches in the current month: the second branch's is removed, so that branch shows "Chưa đặt chỉ tiêu".
      await tx.execute(sql`delete from sales_target where tenant_id = ${tenant.id} and branch_id = ${branches[1]} and month = ${iso(cur.y, cur.m, 1)}::date`);
      await tx.execute(sql`alter table lead enable trigger lead_stamp`);
      await tx.execute(sql`alter table lead enable trigger lead_guard`);
      // The renewal matches (renewed courses) are checked when the transaction ends.
      await tx.execute(sql`set constraints enrolment_renewal_match immediate`);
    },
    owner,
  );
  // The payments' commission lines are written by the job, as the shared seed does.
  await withSystemActor(tenant.id, (tx) => tx.execute(sql`select * from app_commission_accrue_pending(5000)`), app);
  console.log("demo-owner-overview: students, renewals, leavers, leads, targets and payments added for 13 months");
} finally {
  await closeOwner();
  await closeApp();
}
