/**
 * The seed's branch transfers (#273, `week4.moves` in scripts/db/seed-data.mts): two students per
 * center are moved to the other branch by app_transfer_enrolment() itself, the only way a student
 * changes branch (0067). The transfer creates the new enrolment, so its id is not fixed and it is
 * not in `records.enrolments`. Tests that compare the database with the seed's enrolments use
 * `enrolmentsAfterMoves`: the seed's list plus the enrolments the moves created, read back from
 * the database (the tenant's owner, both branches).
 */
import { sql } from "drizzle-orm";
import { createDb } from "@/db/client";
import { withTenant } from "@/db/tenant";
import type { SeedEnrolment, SeedTenant } from "../../scripts/db/seed-data.mts";

export { studentsAfterMoves } from "../../scripts/db/seed-data.mts";

export async function enrolmentsAfterMoves(t: SeedTenant): Promise<SeedEnrolment[]> {
  const { db, close } = createDb(process.env.DATABASE_URL!, { max: 1 });
  try {
    const owner = t.users.find((u) => u.role === "owner")!;
    const created = await withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      async (tx) =>
        (await tx.execute(sql`
          select e.id, e.branch_id, e.student_id, e.course_id, e.start_date::text as start_date, e.sessions_purchased,
                 (select ep.agreed_price_vnd from enrolment_price ep where ep.enrolment_id = e.id order by ep.revision desc limit 1) as agreed
            from transfer t join enrolment e on e.tenant_id = t.tenant_id and e.id = t.to_enrolment_id
           where t.idempotency_key = any(${`{${t.records.week4.moves.map((m) => m.idempotencyKey).join(",")}}`}::uuid[])
           order by e.id`)) as unknown as {
          id: string;
          branch_id: string;
          student_id: string;
          course_id: string;
          start_date: string;
          sessions_purchased: number | null;
          agreed: string;
        }[],
      db,
    );
    if (created.length !== t.records.week4.moves.length) throw new Error("the seed's branch transfers are missing: reseed");
    return [
      ...t.records.enrolments,
      ...created.map(
        (e): SeedEnrolment => ({
          id: e.id,
          branchId: e.branch_id,
          studentId: e.student_id,
          courseId: e.course_id,
          startDate: e.start_date,
          sessionsPurchased: e.sessions_purchased,
          agreedPriceVnd: Number(e.agreed),
          salespersonUserId: null,
          source: "manual",
          importJobId: null,
        }),
      ),
    ];
  } finally {
    await close();
  }
}
