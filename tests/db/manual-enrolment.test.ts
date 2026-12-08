// Manual enrolment rules of migration 0021 (issue #34, defaults row 21), against the seeded
// database as the APP role (iem_app). Every test runs in a transaction that is rolled back.
// * Only the owner, branch managers and sales insert enrolments (enrolment_records_insert).
// * Revision 1 of a manual enrolment: list price = the course's current fee at the branch (or
//   NULL without a fee); non-owners must use the fee as the agreed price and need a fee
//   (trigger enrolment_price_fee_guard). Imported enrolments keep their rules (import suites).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userId = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds = [B1, B2]): RequestContext => ({
  tenantId: A.id,
  userId: userId(role),
  role,
  branchIds,
});

/** A student of branch 1 and a course offered there (both branches), with a seeded fee. */
const STUDENT = A.records.students.find((s) => s.branchId === B1 && s.status === "lead")!;
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const FEE = COURSE.feeVnd;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(c: RequestContext, fn: (tx: Tx) => Promise<void>): Promise<void> {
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

type PgFailure = { code?: string; constraint?: string; message: string };
/** Runs `q` inside a savepoint (so the transaction goes on) and returns the Postgres error. */
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}

const insertEnrolment = (courseId = COURSE.id, studentId = STUDENT.id) =>
  sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
      values (${A.id}, ${B1}, ${studentId}, ${courseId}, '2027-01-04') returning id`;

async function enrol(tx: Tx, courseId = COURSE.id): Promise<string> {
  const [row] = (await tx.execute(insertEnrolment(courseId))) as unknown as { id: string }[];
  return row.id;
}

const insertPrice = (enrolmentId: string, list: number | null, agreed: number, revision = 1) =>
  sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
      values (${A.id}, ${B1}, ${enrolmentId}, ${revision}, ${list}, ${agreed})`;

/** As the owner: a course offered at branch 1 with no fee; returns its id. */
async function courseWithoutFee(tx: Tx): Promise<string> {
  const [c] = (await tx.execute(sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
      values (${A.id}, 'Khoá thử chưa có học phí (Mẫu)', 'sessions', 12, 90) returning id`)) as unknown as { id: string }[];
  await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${B1})`);
  return c.id;
}

describe("who may create an enrolment (0021 enrolment_records_insert)", () => {
  it("the seeded course has its fee at branch 1", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [f] = (await tx.execute(
        sql`select fee_vnd from course_fee where course_id = ${COURSE.id} and branch_id = ${B1}`,
      )) as unknown as { fee_vnd: string }[];
      expect(Number(f.fee_vnd)).toBe(FEE);
    });
  });

  it.each(["owner", "branch_manager", "sales"] as const)("%s enrols with the course fee", async (role) => {
    await inRollback(ctx(role, [B1]), async (tx) => {
      const id = await enrol(tx);
      await tx.execute(insertPrice(id, FEE, FEE));
      const [p] = (await tx.execute(
        sql`select list_price_vnd, agreed_price_vnd from enrolment_price where enrolment_id = ${id}`,
      )) as unknown as { list_price_vnd: string; agreed_price_vnd: string }[];
      expect([Number(p.list_price_vnd), Number(p.agreed_price_vnd)]).toEqual([FEE, FEE]);
    });
  });

  it.each(["accountant", "hr", "teacher"] as const)("%s cannot insert an enrolment (row security, 42501)", async (role) => {
    await inRollback(ctx(role, [B1]), async (tx) => {
      const f = await fails(tx, insertEnrolment());
      expect(f.code).toBe("42501");
      expect(f.message).toMatch(/row-level security/);
    });
  });

  it("the accountant still reads the prices of enrolments (unchanged)", async () => {
    await inRollback(ctx("accountant", [B1]), async (tx) => {
      const rows = (await tx.execute(sql`select count(*)::int as n from enrolment_price where branch_id = ${B1}`)) as unknown as { n: number }[];
      expect(rows[0].n).toBeGreaterThan(0);
    });
  });
});

describe("revision 1 of a manual enrolment (0021 enrolment_price_fee_guard, defaults row 21)", () => {
  it.each(["branch_manager", "sales"] as const)("%s cannot set an agreed price other than the fee (42501)", async (role) => {
    await inRollback(ctx(role, [B1]), async (tx) => {
      const id = await enrol(tx);
      for (const agreed of [FEE - 100_000, FEE + 100_000, 0]) {
        const f = await fails(tx, insertPrice(id, FEE, agreed));
        expect(f).toMatchObject({ code: "42501", constraint: "enrolment_price_owner_override" });
      }
    });
  });

  it("sales cannot enter a list price other than the fee, or none while there is one (23514)", async () => {
    await inRollback(ctx("sales", [B1]), async (tx) => {
      const id = await enrol(tx);
      // A discount disguised as a lower list price.
      expect(await fails(tx, insertPrice(id, FEE - 100_000, FEE - 100_000))).toMatchObject({
        code: "23514",
        constraint: "enrolment_price_list_price_fee",
      });
      expect(await fails(tx, insertPrice(id, null, FEE - 100_000))).toMatchObject({
        code: "23514",
        constraint: "enrolment_price_list_price_fee",
      });
    });
  });

  it.each(["branch_manager", "sales"] as const)("%s cannot price an enrolment in a course without a fee", async (role) => {
    await inRollback(ctx("owner", [B1]), async (tx) => {
      const courseId = await courseWithoutFee(tx);
      await setRequestContext(tx, ctx(role, [B1]));
      const id = await enrol(tx, courseId);
      expect(await fails(tx, insertPrice(id, null, 1_000_000))).toMatchObject({
        code: "42501",
        constraint: "enrolment_price_fee_required",
      });
      expect(await fails(tx, insertPrice(id, 1_000_000, 1_000_000))).toMatchObject({
        code: "23514",
        constraint: "enrolment_price_list_price_fee",
      });
    });
  });

  it("the owner may set any agreed price, but the list price must be the fee", async () => {
    await inRollback(ctx("owner", [B1]), async (tx) => {
      const discounted = await enrol(tx);
      await tx.execute(insertPrice(discounted, FEE, FEE - 300_000));
      const free = await enrol(tx);
      await tx.execute(insertPrice(free, FEE, 0));
      const wrongList = await enrol(tx);
      expect(await fails(tx, insertPrice(wrongList, FEE + 1, FEE))).toMatchObject({ code: "23514" });
      expect(await fails(tx, insertPrice(wrongList, null, FEE))).toMatchObject({ code: "23514" });
    });
  });

  it("the owner prices a course without a fee with no list price", async () => {
    await inRollback(ctx("owner", [B1]), async (tx) => {
      const courseId = await courseWithoutFee(tx);
      const id = await enrol(tx, courseId);
      expect(await fails(tx, insertPrice(id, 1_000_000, 1_000_000))).toMatchObject({ code: "23514" });
      await tx.execute(insertPrice(id, null, 1_000_000));
    });
  });

  it("follows the current fee: after the owner changes it, the old fee is refused", async () => {
    await inRollback(ctx("owner", [B1]), async (tx) => {
      await tx.execute(sql`update course_fee set fee_vnd = ${FEE + 500_000} where course_id = ${COURSE.id}`);
      await setRequestContext(tx, ctx("sales", [B1]));
      const id = await enrol(tx);
      expect(await fails(tx, insertPrice(id, FEE, FEE))).toMatchObject({ code: "23514" });
      await tx.execute(insertPrice(id, FEE + 500_000, FEE + 500_000));
    });
  });

  it("a later price for an unpriced manual enrolment follows the same rule, for the accountant too", async () => {
    await inRollback(ctx("owner", [B1]), async (tx) => {
      const id = await enrol(tx);
      await setRequestContext(tx, ctx("accountant", [B1]));
      expect(await fails(tx, insertPrice(id, FEE, FEE - 1))).toMatchObject({
        code: "42501",
        constraint: "enrolment_price_owner_override",
      });
      await tx.execute(insertPrice(id, FEE, FEE));
    });
  });

  it("cancel and re-enrol does not let sales choose a price", async () => {
    const existing = A.records.enrolments.find((e) => e.branchId === B1 && e.source === "manual")!;
    await inRollback(ctx("sales", [B1]), async (tx) => {
      await tx.execute(sql`update enrolment set status = 'cancelled' where id = ${existing.id}`);
      const [again] = (await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${existing.studentId}, ${existing.courseId}, '2027-01-04') returning id`)) as unknown as {
        id: string;
      }[];
      const fee = A.records.courses.find((c) => c.id === existing.courseId)!.feeVnd;
      expect(await fails(tx, insertPrice(again.id, fee, fee - 200_000))).toMatchObject({ code: "42501" });
      // Nor can sales delete the manual enrolment to start over (owner only).
      const deleted = (await tx.execute(sql`delete from enrolment where id = ${existing.id} returning id`)) as unknown as unknown[];
      expect(deleted).toHaveLength(0);
    });
  });

  it("HR and teachers are refused by the tuition policy, not by the guard", async () => {
    for (const role of ["hr", "teacher"] as const) {
      await inRollback(ctx("owner", [B1]), async (tx) => {
        const id = await enrol(tx);
        await setRequestContext(tx, ctx(role, [B1]));
        const f = await fails(tx, insertPrice(id, FEE, FEE));
        expect(f.code).toBe("42501");
        expect(f.message).toMatch(/row-level security/);
      });
    }
  });

  it("revisions above 1 keep the owner-only rule", async () => {
    await inRollback(ctx("branch_manager", [B1]), async (tx) => {
      const id = await enrol(tx);
      await tx.execute(insertPrice(id, FEE, FEE));
      expect(await fails(tx, insertPrice(id, FEE, FEE - 100_000, 2))).toMatchObject({ code: "42501" });
      await setRequestContext(tx, ctx("owner", [B1]));
      await tx.execute(insertPrice(id, FEE, FEE - 100_000, 2));
    });
  });
});
