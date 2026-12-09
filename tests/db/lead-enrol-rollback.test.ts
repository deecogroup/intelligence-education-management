// Lead pipeline QA (issue #108 AC4): when markLeadEnrolled fails, the whole enrolment rolls back
// (same transaction: the enrolment row, the student's status change and the audit entry).
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db } from "@/db/client";
import { enrolment, lead, student } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createEnrolment } from "@/features/enrolments/service";
import { addDaysIso } from "@/features/leads/form";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

vi.mock("@/features/leads/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/leads/service")>()),
  markLeadEnrolled: vi.fn(async () => {
    throw new Error("lead move failed");
  }),
}));

const [A] = SEED_TENANTS;
const B2 = A.branches[1].id;
const salesUser = A.users.find((u) => u.role === "sales")!;
const sales = {
  tenantId: A.id,
  userId: salesUser.id,
  role: "sales" as const,
  branchIds: salesUser.branchIds,
};
const LEAD_B2 = A.records.growth.leads.find((l) => l.branchId === B2)!;
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;
const TODAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh",
}).format(new Date());

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

describe("markLeadEnrolled failure (AC4)", () => {
  it("the enrolment, the student's status and the audit entry roll back with it", async () => {
    const snapshot = () =>
      withTenant(
        sales,
        async (tx) => ({
          enrolments: await tx
            .select({ id: enrolment.id })
            .from(enrolment)
            .where(eq(enrolment.studentId, LEAD_B2.studentId)),
          student: (
            await tx
              .select({ s: student.status })
              .from(student)
              .where(eq(student.id, LEAD_B2.studentId))
          )[0].s,
          lead: (
            await tx
              .select({ s: lead.stage, v: lead.version })
              .from(lead)
              .where(eq(lead.studentId, LEAD_B2.studentId))
          )[0],
          audits: (
            (await tx.execute(
              sql`select count(*)::int as n from audit_log where entity_type = 'enrolment' or action = 'lead.moved'`,
            )) as unknown as { n: number }[]
          )[0].n,
        }),
        app.db,
      );
    const before = await snapshot();
    await expect(
      withTenant(
        sales,
        (tx) =>
          createEnrolment({ tx }, sales, {
            studentId: LEAD_B2.studentId,
            courseId: SHARED.id,
            startDate: addDaysIso(TODAY, 7),
            salespersonUserId: sales.userId,
          }),
        app.db,
      ),
    ).rejects.toThrow("lead move failed");
    expect(await snapshot()).toEqual(before);
  });
});
