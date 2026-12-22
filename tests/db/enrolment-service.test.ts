// Enrol a student by hand (issue #34): the service against the seeded database as the APP role.
// Every test runs in a transaction that is rolled back.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { enrolment, enrolmentPrice, student, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { ENROLMENT_START } from "./relative-dates";
import { createEnrolment, enrolOptions } from "@/features/enrolments/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): PermissionContext & { branchIds: string[] } => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});

/** Course offered at both branches (sold by sessions) and the months course of branch 2. */
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;
const MONTHS = A.records.courses.find((c) => c.billingUnit === "months")!;
const B1_ONLY = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1)!;
const LEAD2 = A.records.students.find((s) => s.branchId === B2 && s.status === "lead")!;
const LEAD1 = A.records.students.find((s) => s.branchId === B1 && s.status === "lead")!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(c: PermissionContext & { branchIds: string[] }, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withTenant(
    c,
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}

const input = (over: Record<string, unknown> = {}) => ({
  studentId: LEAD2.id,
  courseId: SHARED.id,
  startDate: ENROLMENT_START,
  salespersonUserId: user("sales").id,
  ...over,
});

const auditOf = (tx: Tx, id: string) =>
  tx.execute(sql`select data from audit_log where action = 'enrolment.created' and entity_id = ${id}`) as unknown as Promise<{ data: Record<string, unknown> }[]>;

async function priceOf(tx: Tx, enrolmentId: string) {
  return tx.select().from(enrolmentPrice).where(eq(enrolmentPrice.enrolmentId, enrolmentId));
}

describe("enrolOptions (AC1, AC2)", () => {
  it("lists the active courses of the student's branch with their fee and defaults the salesperson to the sales user", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const o = (await enrolOptions({ tx }, ctx("sales"), LEAD2.id))!;
      const ids = o.courses.map((c) => c.id).sort();
      expect(ids).toEqual([SHARED.id, MONTHS.id].sort());
      expect(o.courses.find((c) => c.id === SHARED.id)).toMatchObject({ feeVnd: SHARED.feeVnd, length: SHARED.sessionCount, billingUnit: "sessions" });
      expect(o.courses.find((c) => c.id === MONTHS.id)).toMatchObject({ length: MONTHS.monthCount, billingUnit: "months" });
      expect(o.defaultSalespersonId).toBe(user("sales").id);
      expect(o.salespeople.map((p) => p.id)).toContain(user("sales").id);
      expect(o.canChangePrice).toBe(false);
    });
  });

  it("is null for a student of another branch (404) and forbidden for the accountant", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(await enrolOptions({ tx }, ctx("sales"), LEAD1.id)).toBeNull();
    });
    await inRollback(ctx("accountant"), async (tx) => {
      await expect(enrolOptions({ tx }, ctx("accountant"), LEAD1.id)).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});

describe("createEnrolment", () => {
  it("sales enrols a lead at the fee: enrolment, price revision 1, status enrolled, audit (AC1–AC4, AC6)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const r = await createEnrolment({ tx }, ctx("sales"), input());
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [e] = await tx.select().from(enrolment).where(eq(enrolment.id, r.data.id));
      expect(e).toMatchObject({ branchId: B2, courseId: SHARED.id, sessionsPurchased: SHARED.sessionCount, status: "active", source: "manual", salespersonUserId: user("sales").id, startDate: ENROLMENT_START });
      const prices = await priceOf(tx, r.data.id);
      expect(prices).toHaveLength(1);
      expect(prices[0]).toMatchObject({ revision: 1, listPriceVnd: SHARED.feeVnd, agreedPriceVnd: SHARED.feeVnd });
      expect(Number.isInteger(prices[0].agreedPriceVnd)).toBe(true);
      const [s] = await tx.select({ status: student.status }).from(student).where(eq(student.id, LEAD2.id));
      expect(s.status).toBe("enrolled");
      const [a] = await auditOf(tx, r.data.id);
      expect(a.data).toMatchObject({ studentId: LEAD2.id, courseId: SHARED.id, priceOverridden: false, previousStatus: "lead", agreedPriceVnd: SHARED.feeVnd, purchasedCount: SHARED.sessionCount });
    });
  });

  it("months courses store no sessions (defaults row 29)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const r = await createEnrolment({ tx }, ctx("sales"), input({ courseId: MONTHS.id }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [e] = await tx.select().from(enrolment).where(eq(enrolment.id, r.data.id));
      expect(e.sessionsPurchased).toBeNull();
    });
  });

  it("sales cannot change the price; neither can a branch manager (defaults row 21)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const r = await createEnrolment({ tx }, ctx("sales"), input({ agreedPriceVnd: 1000, reasonCode: "other" }));
      expect(r).toEqual({ ok: false, error: { code: "auth.forbidden" } });
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      const r = await createEnrolment({ tx }, ctx("branch_manager"), input({ studentId: LEAD1.id, salespersonUserId: "", agreedPriceVnd: 1000, reasonCode: "other" }));
      expect(r).toEqual({ ok: false, error: { code: "auth.forbidden" } });
    });
  });

  it("the owner sets another price only with a reason; it is audited (AC3)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const noReason = await createEnrolment({ tx }, ctx("owner"), input({ agreedPriceVnd: "1.500.000" }));
      expect(noReason.ok).toBe(false);
      if (!noReason.ok) expect(noReason.error.fields).toEqual({ reasonCode: "enrolments.reason_required" });
      const r = await createEnrolment({ tx }, ctx("owner"), input({ agreedPriceVnd: "1.500.000", reasonCode: "agreed_discount" }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect((await priceOf(tx, r.data.id))[0]).toMatchObject({ listPriceVnd: SHARED.feeVnd, agreedPriceVnd: 1_500_000 });
      const [a] = await auditOf(tx, r.data.id);
      expect(a.data).toMatchObject({ priceOverridden: true, reasonCode: "agreed_discount", agreedPriceVnd: 1_500_000, listPriceVnd: SHARED.feeVnd });
    });
  });

  it("a course without a fee: the owner must type the price, and needs no reason code", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`delete from course_fee where course_id = ${SHARED.id} and branch_id = ${B2}`);
      const none = await createEnrolment({ tx }, ctx("owner"), input());
      if (!none.ok) expect(none.error.fields).toEqual({ agreedPriceVnd: "enrolments.price_required" });
      expect(none.ok).toBe(false);
      const r = await createEnrolment({ tx }, ctx("owner"), input({ agreedPriceVnd: 2_000_000 }));
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect((await priceOf(tx, r.data.id))[0]).toMatchObject({ listPriceVnd: null, agreedPriceVnd: 2_000_000 });
      expect((await auditOf(tx, r.data.id))[0].data).toMatchObject({ priceOverridden: false, listPriceVnd: null });
    });
  });

  it("warns about an active enrolment in the same course and saves once confirmed (AC5)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect((await createEnrolment({ tx }, ctx("sales"), input())).ok).toBe(true);
      const again = await createEnrolment({ tx }, ctx("sales"), input());
      expect(again).toEqual({ ok: false, error: { code: "enrolments.already_enrolled", meta: { courseId: SHARED.id } } });
      const confirmed = await createEnrolment({ tx }, ctx("sales"), input({ overrideDuplicate: true }));
      expect(confirmed.ok).toBe(true);
    });
  });

  it("refuses roles and places outside the rules (AC7)", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      await inRollback(ctx(role), async (tx) => {
        await expect(createEnrolment({ tx }, ctx(role), input())).rejects.toBeInstanceOf(ForbiddenError);
      });
    }
    await inRollback(ctx("sales"), async (tx) => {
      // A student of another branch: not found.
      expect(await createEnrolment({ tx }, ctx("sales"), input({ studentId: LEAD1.id }))).toEqual({ ok: false, error: { code: "not_found" } });
      // A course not offered at the student's branch: 422.
      const r = await createEnrolment({ tx }, ctx("sales"), input({ courseId: B1_ONLY.id }));
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ code: "validation.invalid", fields: { courseId: "enrolments.course_not_offered" } });
      // A salesperson who does not work at the branch.
      const s = await createEnrolment({ tx }, ctx("sales"), input({ salespersonUserId: user("accountant").id }));
      if (!s.ok) expect(s.error.fields).toEqual({ salespersonUserId: "enrolments.salesperson_invalid" });
      expect(s.ok).toBe(false);
    });
    // Another tenant's student: not found.
    await inRollback(ctx("owner", B), async (tx) => {
      expect(await createEnrolment({ tx }, ctx("owner", B), input({ salespersonUserId: "" }))).toEqual({ ok: false, error: { code: "not_found" } });
    });
  });

  it("validates the start date", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const bad = await createEnrolment({ tx }, ctx("sales"), input({ startDate: "04/01/2027" }));
      if (!bad.ok) expect(bad.error.fields).toEqual({ startDate: "enrolments.invalid_date" });
      const far = await createEnrolment({ tx }, ctx("sales"), input({ startDate: "2099-01-01" }));
      if (!far.ok) expect(far.error.fields).toEqual({ startDate: "enrolments.date_too_far" });
      const past = await createEnrolment({ tx }, ctx("sales"), input({ startDate: "1990-01-01" }));
      if (!past.ok) expect(past.error.fields).toEqual({ startDate: "enrolments.date_too_far" });
      expect(bad.ok || far.ok || past.ok).toBe(false);
    });
  });
});
