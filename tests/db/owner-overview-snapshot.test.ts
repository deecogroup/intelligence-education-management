// The owner overview pages read all their figures in one REPEATABLE READ snapshot (#603).
// A payment is committed through a second connection between two reads of the money overview
// (earned tuition, cash, discounts, overdue). With a snapshot every figure is the same before and after;
// without one (READ COMMITTED) the cash figure moves, so the test is meaningful. Fake data only. The
// committed rows are removed again over the owner connection when the file is done.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant, withTenantSnapshot } from "@/db/tenant";
import { getCashMonths } from "@/features/finance-reports/cash-service";
import { getComparisonFlows } from "@/features/owner-overview/compare-service";
import { getOverviewEarned, getOverviewFlows } from "@/features/owner-overview/money-service";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const owner: StaffContext = { actorType: "user", tenantId: A.id, userId: user("owner").id, role: "owner", branchIds: A.branches.map((b) => b.id) };
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1))!;
const MONTH = "2025-07";
const q = { branchIds: [B1], month: MONTH };

let app: { db: Db; close: () => Promise<void> };
const committedStudents: string[] = [];
let counters: { branch_id: string; year: number; next_number: number }[] = [];
const ownerSql = () => postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
const FORCED = ["commission_accrual_job", "receipt", "payment", "receipt_counter", "enrolment_price", "enrolment", "student"];
const rows = async <T>(tx: Tx, query: ReturnType<typeof sql>) => (await tx.execute(query)) as unknown as T[];

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  // Read through the app role in tenant context: the owner role has FORCE RLS and no tenant, so it would see no rows.
  counters = await withTenant(
    owner,
    async (tx) => (await rows<{ branch_id: string; year: number; next_number: number }>(tx, sql`select branch_id::text as branch_id, year, next_number from receipt_counter where tenant_id = ${A.id}`)).map((x) => ({ branch_id: x.branch_id, year: Number(x.year), next_number: Number(x.next_number) })),
    app.db,
  );
  expect(counters.length).toBeGreaterThan(0);
});

/** Removes every row the committed payments created, then puts the receipt counters back as they were. */
afterAll(async () => {
  if (app) {
    const s = ownerSql();
    try {
      await s.begin(async (tx) => {
        for (const t of FORCED) await tx.unsafe(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
        if (committedStudents.length > 0) {
          const ids = committedStudents;
          const enr = (await tx`select id from enrolment where student_id in ${tx(ids)}`).map((x) => x.id as string);
          const pay = enr.length ? (await tx`select id from payment where enrolment_id in ${tx(enr)}`).map((x) => x.id as string) : [];
          if (pay.length > 0) {
            await tx`delete from commission_accrual_job where payment_id in ${tx(pay)}`;
            await tx`delete from receipt where payment_id in ${tx(pay)}`;
            await tx`delete from payment where id in ${tx(pay)}`;
          }
          if (enr.length > 0) {
            await tx`delete from enrolment_price where enrolment_id in ${tx(enr)}`;
            await tx`delete from enrolment where id in ${tx(enr)}`;
          }
          await tx`delete from student where id in ${tx(ids)}`;
        }
        const keep = counters.map((c) => `('${c.branch_id}'::uuid, ${c.year})`);
        await tx.unsafe(`delete from receipt_counter where tenant_id = '${A.id}' ${keep.length ? `and (branch_id, year) not in (${keep.join(",")})` : ""}`);
        for (const c of counters) await tx`update receipt_counter set next_number = ${c.next_number} where tenant_id = ${A.id} and branch_id = ${c.branch_id} and year = ${c.year}`;
        for (const t of FORCED) await tx.unsafe(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      });
    } finally {
      await s.end({ timeout: 5 });
    }
  }
  await app?.close();
});

let seq = 0;
/** A student with an enrolment started in the month and a price, paid in part at `at`: committed on its own connection. */
async function commitPayment(amount: number, at: string) {
  await withTenant(
    owner,
    async (tx) => {
      const code = `OV-${++seq}-${Date.now().toString(36)}`;
      const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B1}, ${code}, ${`Học Viên Tổng Quan ${code} (Mẫu)`}) returning id`);
      committedStudents.push(s.id);
      const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${s.id}, ${STARTERS.id}, '2025-07-01'::date, 10) returning id`);
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                           values (${A.id}, ${B1}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${B1}), 20000000, ${user("owner").id})`);
      await tx.execute(sql`select * from app_record_payment(${e.id}::uuid, ${amount}::bigint, 'cash', ${at}::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
    },
    app.db,
  );
}

/** The money overview's reads, then (after a payment committed) the same reads again. */
async function readAcrossPayment(run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>) {
  return run(async (tx) => {
    const earned1 = await getOverviewEarned(tx, owner, q);
    const flows1 = await getOverviewFlows(tx, owner, q);
    await commitPayment(3_000_000, "2025-07-10T09:00:00+07:00");
    const earned2 = await getOverviewEarned(tx, owner, q);
    const flows2 = await getOverviewFlows(tx, owner, q);
    const cash2 = await getCashMonths(tx, owner, { branchIds: [B1], from: MONTH, to: MONTH });
    return { earned1, flows1, earned2, flows2, cash2 };
  });
}
const cashOf = (flows: Awaited<ReturnType<typeof getOverviewFlows>>) => flows.cash.total.collectedVnd;

describe("owner overview under a concurrent payment (#603)", () => {
  it("in one snapshot earned tuition, cash, discounts and overdue are the same before and after, and the payment shows on the next read", async () => {
    const out = await readAcrossPayment((fn) => withTenantSnapshot(owner, fn, app.db));
    expect(out.flows2).toEqual(out.flows1);
    expect(out.earned2).toEqual(out.earned1);
    expect(out.cash2.total.collectedVnd).toBe(cashOf(out.flows1));
    const next = await withTenantSnapshot(owner, (tx) => getOverviewFlows(tx, owner, q), app.db);
    expect(cashOf(next)).toBe(cashOf(out.flows1) + 3_000_000);
  });

  it("without one (READ COMMITTED) the cash figure moves between the reads, so the test is meaningful", async () => {
    const out = await readAcrossPayment((fn) => withTenant(owner, fn, app.db));
    expect(cashOf(out.flows2)).toBe(cashOf(out.flows1) + 3_000_000);
    expect(out.cash2.total.collectedVnd).toBe(cashOf(out.flows2));
  });

  it("the comparison reads agree with the money overview inside one snapshot while a payment commits", async () => {
    const out = await withTenantSnapshot(
      owner,
      async (tx) => {
        const before = await getComparisonFlows(tx, owner, q);
        await commitPayment(1_000_000, "2025-07-12T09:00:00+07:00");
        const after = await getComparisonFlows(tx, owner, q);
        const flows = await getOverviewFlows(tx, owner, q);
        return { before, after, flows };
      },
      app.db,
    );
    expect(out.after).toEqual(out.before);
    expect(out.after.money.cash.rows).toEqual(out.flows.cash.rows.filter((r) => r.month === MONTH));
    expect(out.after.money.overdue).toEqual(out.flows.overdue);
  });
});
