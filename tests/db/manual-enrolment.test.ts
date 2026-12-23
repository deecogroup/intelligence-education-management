// Manual enrolment rules of migration 0021 (issue #34, defaults row 21), against the seeded
// database as the APP role (iem_app). Every test runs in a transaction that is rolled back.
// * Only the owner, branch managers and sales insert enrolments (enrolment_records_insert).
// * Revision 1 of a manual enrolment: list price = the course's current fee at the branch (or
//   NULL without a fee); non-owners need a fee and may not go above it (trigger
//   enrolment_price_fee_guard). Imported enrolments keep their rules (import suites).
// * Since 0084 (#111, price calculator): a non-owner's agreed price below the fee is accepted by
//   the insert and decided at commit (enrolment_price_agreed_fee, deferred): without discount
//   lines it is refused (42501 enrolment_price_owner_override); with lines 0051's
//   enrolment_discount_agreed_price holds it to fee - lines. The commit is simulated with
//   SET CONSTRAINTS ... IMMEDIATE inside a savepoint, and once with a real commit.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0079, ROLLBACK_0079 } from "./rollback-0079";
import { REAPPLY_0082, ROLLBACK_0082 } from "./rollback-0082";
import { DOWN_0083, REAPPLY_0083, ROLLBACK_0083, UP_0083 } from "./rollback-0083";
import { DOWN_0084, REAPPLY_0084, ROLLBACK_0084, UP_0084 } from "./rollback-0084";
import { DOWN_0085, REAPPLY_0085, ROLLBACK_0085, UP_0085 } from "./rollback-0085";
import { REAPPLY_0086, ROLLBACK_0086 } from "./rollback-0086";
import { REAPPLY_0087, ROLLBACK_0087 } from "./rollback-0087";
import { endEnrolment } from "./end-enrolment";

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

/** The two commit-time checks of a price decision (0084, 0051). */
const AT_COMMIT = sql`set constraints enrolment_price_agreed_fee, enrolment_discount_agreed_price immediate`;
const BACK_TO_DEFERRED = sql`set constraints enrolment_price_agreed_fee, enrolment_discount_agreed_price deferred`;
/** Runs `qs` and the commit-time checks inside a savepoint; returns the error (the savepoint is undone). */
async function failsAtCommit(tx: Tx, ...qs: ReturnType<typeof sql>[]): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      for (const q of qs) await sp.execute(q);
      await sp.execute(AT_COMMIT);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the commit-time checks to fail");
}
/** Runs the commit-time checks now (they must pass), then defers them again. */
async function passesAtCommit(tx: Tx): Promise<void> {
  await tx.execute(AT_COMMIT);
  await tx.execute(BACK_TO_DEFERRED);
}
/** The seeded active promotion: 200,000 off, every course, both branches, not combinable. */
const ACTIVE = A.records.growth.promotions.find((p) => p.status === "active")!;
const discountLine = (enrolmentId: string, promotionId: string, amount: number) =>
  sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd)
      values (${A.id}, ${B1}, ${enrolmentId}, 1, ${promotionId}, ${amount})`;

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
  it.each(["branch_manager", "sales"] as const)("%s cannot set an agreed price above the fee (42501 at the insert)", async (role) => {
    await inRollback(ctx(role, [B1]), async (tx) => {
      const id = await enrol(tx);
      for (const agreed of [FEE + 1, FEE + 100_000]) {
        const f = await fails(tx, insertPrice(id, FEE, agreed));
        expect(f).toMatchObject({ code: "42501", constraint: "enrolment_price_owner_override" });
      }
    });
  });

  it.each(["branch_manager", "sales"] as const)(
    "%s: a price below the fee without promotion lines is refused at commit (42501, 0084)",
    async (role) => {
      await inRollback(ctx(role, [B1]), async (tx) => {
        for (const agreed of [FEE - 100_000, FEE - 1, 0]) {
          const id = await enrol(tx);
          const f = await failsAtCommit(tx, insertPrice(id, FEE, agreed));
          expect(f, String(agreed)).toMatchObject({ code: "42501", constraint: "enrolment_price_owner_override" });
        }
        // The fee itself is never checked at commit.
        const id = await enrol(tx);
        await tx.execute(insertPrice(id, FEE, FEE));
        await passesAtCommit(tx);
      });
    },
  );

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
      const above = await enrol(tx);
      await tx.execute(insertPrice(above, FEE, FEE + 300_000));
      // The owner's override needs no promotion line at commit either (0084).
      await passesAtCommit(tx);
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
      expect(await fails(tx, insertPrice(id, FEE, FEE + 1))).toMatchObject({
        code: "42501",
        constraint: "enrolment_price_owner_override",
      });
      expect(await failsAtCommit(tx, insertPrice(id, FEE, FEE - 1))).toMatchObject({
        code: "42501",
        constraint: "enrolment_price_owner_override",
      });
      await tx.execute(insertPrice(id, FEE, FEE));
      await passesAtCommit(tx);
    });
  });

  it("cancel and re-enrol does not let sales choose a price", async () => {
    const existing = A.records.enrolments.find((e) => e.branchId === B1 && e.source === "manual")!;
    await inRollback(ctx("sales", [B1]), async (tx) => {
      await tx.execute(endEnrolment(existing.id, "cancelled"));
      const [again] = (await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${existing.studentId}, ${existing.courseId}, '2027-01-04') returning id`)) as unknown as {
        id: string;
      }[];
      const fee = A.records.courses.find((c) => c.id === existing.courseId)!.feeVnd;
      expect(await failsAtCommit(tx, insertPrice(again.id, fee, fee - 200_000))).toMatchObject({
        code: "42501",
        constraint: "enrolment_price_owner_override",
      });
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

describe("price decisions with promotions (0084, #111 AC4)", () => {
  /** As the owner: an active percent promotion for every course at branch 1; returns its id. */
  async function percentPromotion(tx: Tx, bp: number, o: { combinable?: boolean; limit?: number } = {}): Promise<string> {
    const [p] = (await tx.execute(sql`insert into promotion (tenant_id, name, discount_type, percent_bp, all_courses, valid_from,
                                        combinable, usage_limit, status)
        values (${A.id}, ${`Giảm ${bp / 100}% (mẫu)`}, 'percent', ${bp}, true, '2026-01-01', ${o.combinable ?? false},
                ${o.limit ?? null}, 'active') returning id`)) as unknown as { id: string }[];
    await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B1})`);
    return p.id;
  }

  it.each(["owner", "branch_manager", "sales"] as const)("%s saves fee - promotion lines; the usage count rises", async (role) => {
    await inRollback(ctx(role, [B1]), async (tx) => {
      const before = Number(
        ((await tx.execute(sql`select times_used from promotion where id = ${ACTIVE.id}`)) as unknown as { times_used: number }[])[0]
          .times_used,
      );
      const id = await enrol(tx);
      await tx.execute(insertPrice(id, FEE, FEE - 200_000));
      await tx.execute(discountLine(id, ACTIVE.id, 200_000));
      await passesAtCommit(tx);
      const [after] = (await tx.execute(sql`select times_used from promotion where id = ${ACTIVE.id}`)) as unknown as { times_used: number }[];
      expect(Number(after.times_used)).toBe(before + 1);
    });
  });

  it("two combinable percent lines, each rounded to 1,000 đồng, add up (sales)", async () => {
    await inRollback(ctx("owner", [B1]), async (tx) => {
      const p10 = await percentPromotion(tx, 1000, { combinable: true });
      const p5 = await percentPromotion(tx, 555, { combinable: true });
      await setRequestContext(tx, ctx("sales", [B1]));
      // Exact 10% and 5.55% of the fee, rounded up to the next 1,000 (the most the guard allows).
      const l10 = Math.ceil((FEE * 1000) / 10_000 / 1000) * 1000;
      const l5 = Math.ceil((FEE * 555) / 10_000 / 1000) * 1000;
      const id = await enrol(tx);
      await tx.execute(insertPrice(id, FEE, FEE - l10 - l5));
      await tx.execute(discountLine(id, p10, l10));
      await tx.execute(discountLine(id, p5, l5));
      await passesAtCommit(tx);
    });
  });

  describe("attacks as iem_app (non-owner)", () => {
    it("sales commits a price below the fee without lines: the real commit is refused, nothing is saved", async () => {
      let enrolmentId = "";
      const err = await withTenant(
        ctx("sales", [B1]),
        async (tx) => {
          enrolmentId = await enrol(tx);
          await tx.execute(insertPrice(enrolmentId, FEE, FEE - 500_000));
        },
        app.db,
      ).then(
        () => null,
        (e: { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } }) => e.cause ?? e,
      );
      expect(err).toMatchObject({ code: "42501", constraint_name: "enrolment_price_owner_override" });
      await withTenant(
        ctx("owner"),
        async (tx) => {
          const left = (await tx.execute(sql`select 1 from enrolment where id = ${enrolmentId}`)) as unknown as unknown[];
          expect(left).toHaveLength(0);
        },
        app.db,
      );
    });

    it.each(["branch_manager", "sales"] as const)("%s: lines that do not add up to fee - agreed are refused at commit", async (role) => {
      await inRollback(ctx(role, [B1]), async (tx) => {
        // A bigger cut than the line gives.
        let id = await enrol(tx);
        expect(await failsAtCommit(tx, insertPrice(id, FEE, FEE - 500_000), discountLine(id, ACTIVE.id, 200_000))).toMatchObject({
          code: "23514",
          constraint: "enrolment_discount_agreed_price",
        });
        // A line on a price left at the fee.
        id = await enrol(tx);
        expect(await failsAtCommit(tx, insertPrice(id, FEE, FEE), discountLine(id, ACTIVE.id, 200_000))).toMatchObject({
          code: "23514",
          constraint: "enrolment_discount_agreed_price",
        });
        // A line worth more than its promotion (200,000), with the price to match.
        id = await enrol(tx);
        await tx.execute(insertPrice(id, FEE, FEE - 300_000));
        expect(await fails(tx, discountLine(id, ACTIVE.id, 300_000))).toMatchObject({
          code: "23514",
          constraint: "enrolment_discount_over_promotion_value",
        });
      });
    });

    it("a draft or another branch's promotion cannot carry a non-owner's lower price", async () => {
      const draft = A.records.growth.promotions.find((p) => p.status === "draft")!;
      await inRollback(ctx("branch_manager", [B1]), async (tx) => {
        const id = await enrol(tx);
        await tx.execute(insertPrice(id, FEE, FEE - 100_000));
        expect(await fails(tx, discountLine(id, draft.id, 100_000))).toMatchObject({
          code: "23514",
          constraint: "enrolment_discount_promotion_unavailable",
        });
        // Without a valid line, the lower price fails at commit.
        expect(await failsAtCommit(tx)).toMatchObject({ code: "42501", constraint: "enrolment_price_owner_override" });
      });
    });
  });
});

describe("rollback of 0084 (drizzle/down/0084_promotion_price_decisions.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ fee: string; disc: string; trg: number; fn: number }[]>`
        select (select prosrc from pg_proc where proname = 'enrolment_price_fee_guard') as fee,
               (select prosrc from pg_proc where proname = 'enrolment_discount_guard') as disc,
               (select count(*)::int from pg_trigger where tgname = 'enrolment_price_agreed_fee') as trg,
               (select count(*)::int from pg_proc where proname = 'enrolment_price_agreed_fee_check') as fn`
    )[0];

  it("refuses while a non-owner's first price carries discount lines", async () => {
    const d = A.records.growth.discounts[0];
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE enrolment_price NO FORCE ROW LEVEL SECURITY`);
      await tx`update enrolment_price set created_by = ${userId("sales")} where enrolment_id = ${d.enrolmentId} and revision = 1`;
      await tx.unsafe(`ALTER TABLE enrolment_price FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(DOWN_0084);
      return "ran";
    });
    expect((err as Error).message).toMatch(/priced with promotions by a non-owner exist; remove or re-price them by hand before rolling back 0084/);
  });

  it("restores 0021's and 0051's guards and drops the commit check; the up file restores 0084", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0084); // the seed's discounted prices are the owner's
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0084); // 0084, then 0085 (#133), 0086 (#76) and 0087 (#116), which ROLLBACK_0084 rolled back first
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ trg: 1, fn: 1 });
    expect(out.before.fee).toMatch(/NEW\.agreed_price_vnd < 0 OR NEW\.agreed_price_vnd > v_fee/);
    expect(out.before.disc).toMatch(/\+ 9999999\) \/ 10000000\) \* 1000/);
    // 0138 (#112) replaced 0084's "standard only" with the condition check; ROLLBACK_0084 rolls it back first.
    expect(out.before.disc).toMatch(/enrolment_discount_condition_not_met/);
    expect(out.down.disc).not.toMatch(/v_promo\.kind/);
    expect(out.down).toMatchObject({ trg: 0, fn: 0 });
    expect(out.down.fee).toMatch(/IF NEW\.agreed_price_vnd <> v_fee THEN/);
    expect(out.down.disc).toMatch(/\(v_list \* v_promo\.percent_bp \+ 9999\) \/ 10000, v_list\)/);
    expect(out.up).toEqual(out.before);
  });

  it("is rolled back first by ROLLBACK_0083 / ROLLBACK_0082 (newest first) and re-applied last by REAPPLY_0083 / REAPPLY_0082", () => {
    // 0084 (idx 70) is newer than 0083 (idx 69, #290), 0085 (idx 71, #133) newer than 0084 and
    // 0086 (idx 72, #76) newer than 0085, and 0087 (idx 73, #116) newest: 0087, 0086, 0085, 0084,
    // then 0083 down; 0083, 0084, 0085, 0086, then 0087 up.
    expect(ROLLBACK_0085).toBe(`${ROLLBACK_0086}\n${DOWN_0085}`);
    expect(REAPPLY_0085).toBe(`${UP_0085}\n${REAPPLY_0086}`);
    expect(ROLLBACK_0084).toBe(`${ROLLBACK_0085}\n${DOWN_0084}`);
    expect(REAPPLY_0084).toBe(`${UP_0084}\n${REAPPLY_0085}`);
    expect(ROLLBACK_0084.startsWith(`${ROLLBACK_0086}\n`)).toBe(true);
    expect(REAPPLY_0084.endsWith(`\n${REAPPLY_0086}`)).toBe(true);
    expect(ROLLBACK_0084.startsWith(`${ROLLBACK_0087}\n`)).toBe(true);
    expect(REAPPLY_0084.endsWith(`\n${REAPPLY_0087}`)).toBe(true);
    expect(ROLLBACK_0083).toBe(`${ROLLBACK_0084}\n${DOWN_0083}`);
    expect(REAPPLY_0083).toBe(`${UP_0083}\n${REAPPLY_0084}`);
    expect(ROLLBACK_0082.startsWith(`${ROLLBACK_0083}\n`)).toBe(true);
    expect(REAPPLY_0082.endsWith(`\n${REAPPLY_0083}`)).toBe(true);
    expect(ROLLBACK_0082.startsWith(`${ROLLBACK_0084}\n`)).toBe(true);
    expect(REAPPLY_0082.endsWith(`\n${REAPPLY_0084}`)).toBe(true);
    expect(ROLLBACK_0079.startsWith(`${ROLLBACK_0084}\n`)).toBe(true);
    expect(REAPPLY_0079.endsWith(`\n${REAPPLY_0084}`)).toBe(true);
  });
});
