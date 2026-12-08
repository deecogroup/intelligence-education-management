// Course catalogue (issue #29, drizzle/0013_course_catalogue.sql; defaults rows 30 and 36):
// the app flows of the catalogue under the policies of 0004/0005, as the APP role against the
// seed (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at
// branch 2, accountant, HR and teacher at both. Seed courses: [0] at branches 1 and 2, [1] at
// branch 1, [2] at branch 2; all have enrolments. Every case rolls back, except the "later
// transaction" case (b), which commits a fake course and removes it again (afterAll as well).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { COURSE_STATUSES, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit/write";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const multiBranch = rec.courses.find((c) => c.branchIds.length === 2)!;
const branchOneOnly = rec.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1)!;
const INACTIVE = COURSE_STATUSES.find((s) => s !== "active")!;

function ctx(role: StaffRole): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
const committed: string[] = [];

async function rows<T = Record<string, unknown>>(tx: Db | Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** Runs the statements in one transaction (always rolled back); the SQLSTATE and message of the first failure. */
async function failsIn(c: RequestContext, ...qs: ReturnType<typeof sql>[]): Promise<{ code?: string; message: string }> {
  try {
    await withTenant(
      c,
      async (tx) => {
        for (const q of qs) await tx.execute(q);
        throw new Error("no error");
      },
      app.db,
    );
  } catch (e) {
    const err = e as { message: string; code?: string; cause?: { message?: string; code?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message };
  }
  throw new Error("unreachable");
}

const insertCourse = (id: string, name = `Khoá thử ${id.slice(0, 8)}`) =>
  sql`insert into course (id, tenant_id, name, level, billing_unit, session_count, session_minutes)
      values (${id}, ${A.id}, ${name}, 'A1', 'sessions', 24, 90)`;
const offer = (courseId: string, branchId: string) =>
  sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${courseId}, ${branchId})`;
const setFee = (courseId: string, branchId: string, fee: number, by: string) =>
  sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd, updated_by)
      values (${A.id}, ${courseId}, ${branchId}, ${fee}, ${by})`;
const ownerId = ctx("owner").userId!;

async function removeCourse(id: string) {
  await withTenant(
    ctx("owner"),
    async (tx) => {
      await tx.execute(sql`delete from course_fee where course_id = ${id}`);
      await tx.execute(sql`delete from course_branch where course_id = ${id}`);
      await tx.execute(sql`delete from course where id = ${id}`);
    },
    app.db,
  );
}

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  expect(multiBranch && branchOneOnly).toBeTruthy();
  expect(rec.enrolments.some((e) => e.courseId === multiBranch.id)).toBe(true);
});
afterAll(async () => {
  for (const id of committed) await removeCourse(id);
  await app.close();
});

describe("(a) owner: create with branches and one fee, change the fee", () => {
  it("creates a course offered at two branches with the same fee at both, audited", async () => {
    const id = randomUUID();
    const result = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(insertCourse(id));
      await tx.execute(offer(id, B1));
      await tx.execute(offer(id, B2));
      await tx.execute(setFee(id, B1, 3_000_000, ownerId));
      await tx.execute(setFee(id, B2, 3_000_000, ownerId));
      await writeAudit(tx, {
        action: "course.created",
        entityType: "course",
        entityId: id,
        metadata: { branchCount: 2 },
      });
      return {
        fees: await rows<{ fee: string }>(tx, sql`select fee_vnd::text as fee from course_fee where course_id = ${id}`),
        audit: await rows<{ data: unknown }>(
          tx,
          sql`select data from audit_log where entity_type = 'course' and entity_id = ${id}`,
        ),
      };
    });
    expect(result.fees.map((f) => f.fee)).toEqual(["3000000", "3000000"]);
    expect(result.audit).toEqual([{ data: { branchCount: 2 } }]);
  });

  it("changes the fee at every branch with a version bump; agreed prices of enrolments stay", async () => {
    const c = multiBranch;
    const result = await inRolledBack(ctx("owner"), async (tx) => {
      const pricesBefore = await rows(
        tx,
        sql`select p.id, p.revision, p.agreed_price_vnd, p.list_price_vnd from enrolment_price p
            join enrolment e on e.tenant_id = p.tenant_id and e.id = p.enrolment_id
            where e.course_id = ${c.id} order by p.id`,
      );
      const [old] = await rows<{ fee: string }>(
        tx,
        sql`select fee_vnd::text as fee from course_fee where course_id = ${c.id} and branch_id = ${B1}`,
      );
      const updated = await rows<{ version: number }>(
        tx,
        sql`update course_fee set fee_vnd = 4_500_000, version = version + 1, updated_by = ${ownerId}
            where course_id = ${c.id} returning version`,
      );
      await writeAudit(tx, {
        action: "course.fee_changed",
        entityType: "course",
        entityId: c.id,
        metadata: { oldFeeVnd: Number(old.fee), newFeeVnd: 4_500_000 },
      });
      const pricesAfter = await rows(
        tx,
        sql`select p.id, p.revision, p.agreed_price_vnd, p.list_price_vnd from enrolment_price p
            join enrolment e on e.tenant_id = p.tenant_id and e.id = p.enrolment_id
            where e.course_id = ${c.id} order by p.id`,
      );
      const [audit] = await rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where action = 'course.fee_changed' and entity_id = ${c.id}`,
      );
      return { pricesBefore, pricesAfter, updated, audit, old: Number(old.fee) };
    });
    expect(result.updated).toEqual([{ version: 2 }, { version: 2 }]);
    expect(result.pricesBefore.length).toBeGreaterThan(0);
    expect(result.pricesAfter).toEqual(result.pricesBefore);
    expect(result.audit.data).toEqual({ oldFeeVnd: result.old, newFeeVnd: 4_500_000 });
  });

  it("no trigger on course or course_fee writes enrolment prices", async () => {
    const triggers = await inRolledBack(ctx("owner"), (tx) =>
      rows<{ table: string; trigger: string }>(
        tx,
        sql`select c.relname as table, t.tgname as trigger from pg_trigger t join pg_class c on c.oid = t.tgrelid
            where not t.tgisinternal and c.relname in ('course', 'course_branch', 'course_fee') order by 1, 2`,
      ),
    );
    expect(triggers).toEqual([
      { table: "course", trigger: "course_stamp_write_xact" },
      { table: "course", trigger: "course_touch_updated_at" },
      { table: "course_fee", trigger: "course_fee_touch_updated_at" },
    ]);
  });
});

describe("(b) branch manager (branch 1)", () => {
  it("creates a course and offers it at branch 1 in one transaction, then edits it later", async () => {
    const id = randomUUID();
    committed.push(id);
    await withTenant(
      ctx("branch_manager"),
      async (tx) => {
        await tx.execute(insertCourse(id));
        await tx.execute(offer(id, B1));
      },
      app.db,
    );
    const edited = await inRolledBack(ctx("branch_manager"), (tx) =>
      rows(
        tx,
        sql`update course set name = ${`Khoá sửa ${id.slice(0, 8)}`}, session_count = 30, session_minutes = 120,
            version = version + 1 where id = ${id} and version = 1 returning version`,
      ),
    );
    expect(edited).toEqual([{ version: 2 }]);
    // Cannot offer it at branch 2 (not theirs): RLS refuses the row.
    const atB2 = await failsIn(ctx("branch_manager"), offer(id, B2));
    expect(atB2.code).toBe("42501");
    // Cannot set its fee: fees are the owner's.
    const fee = await failsIn(ctx("branch_manager"), setFee(id, B1, 1_000_000, ctx("branch_manager").userId!));
    expect(fee.code).toBe("42501");
    // Deletes it in a later transaction: bump version, remove the offer, delete the course.
    const deleted = await withTenant(
      ctx("branch_manager"),
      async (tx) => {
        await tx.execute(sql`update course set version = version + 1 where id = ${id}`);
        await tx.execute(sql`delete from course_branch where course_id = ${id}`);
        return rows(tx, sql`delete from course where id = ${id} returning id`);
      },
      app.db,
    );
    expect(deleted).toEqual([{ id }]);
    committed.splice(committed.indexOf(id), 1);
  });

  it("creating without an offer in the same transaction leaves an owner's course the manager cannot claim", async () => {
    const id = randomUUID();
    committed.push(id);
    await withTenant(ctx("branch_manager"), (tx) => tx.execute(insertCourse(id)), app.db);
    const claim = await failsIn(ctx("branch_manager"), offer(id, B1));
    expect(claim.code).toBe("42501");
    await removeCourse(id); // the owner can
    committed.splice(committed.indexOf(id), 1);
  });

  it("edits a branch-1-only course; cannot edit a course offered at branches 1 and 2 (no row updated)", async () => {
    const [own, shared, status] = await inRolledBack(ctx("branch_manager"), async (tx) => [
      await rows(tx, sql`update course set level = 'B1+' where id = ${branchOneOnly.id} returning id`),
      await rows(tx, sql`update course set level = 'X' where id = ${multiBranch.id} returning id`),
      await rows(tx, sql`update course set status = ${INACTIVE} where id = ${multiBranch.id} returning id`),
    ]);
    expect(own).toHaveLength(1);
    expect(shared).toEqual([]);
    expect(status).toEqual([]);
    expect(
      await inRolledBack(ctx("branch_manager"), (tx) =>
        rows(tx, sql`delete from course where id = ${multiBranch.id} returning id`),
      ),
    ).toEqual([]);
  });

  it("cannot insert or change a course fee, even at branch 1 (owner only)", async () => {
    const ins = await failsIn(ctx("branch_manager"), setFee(branchOneOnly.id, B1, 1, ctx("branch_manager").userId!));
    expect(ins.code).toBe("42501");
    expect(ins.message).toMatch(/row-level security/);
    const [upd, del, seen] = await inRolledBack(ctx("branch_manager"), async (tx) => [
      await rows(tx, sql`update course_fee set fee_vnd = 1 where course_id = ${branchOneOnly.id} returning 1`),
      await rows(tx, sql`delete from course_fee where course_id = ${branchOneOnly.id} returning 1`),
      await rows(tx, sql`select fee_vnd from course_fee where course_id = ${branchOneOnly.id}`),
    ]);
    expect(upd).toEqual([]);
    expect(del).toEqual([]);
    expect(seen).toHaveLength(1); // reads the fee at their branch
  });
});

describe("(c) owner adds and removes offers", () => {
  it("adds an offer at a new branch with that branch's fee in one transaction", async () => {
    const c = branchOneOnly;
    const fees = await inRolledBack(ctx("owner"), async (tx) => {
      const [{ fee }] = await rows<{ fee: number }>(
        tx,
        sql`select fee_vnd::int as fee from course_fee where course_id = ${c.id} and branch_id = ${B1}`,
      );
      await tx.execute(offer(c.id, B2));
      await tx.execute(setFee(c.id, B2, fee, ownerId));
      return rows<{ fee: number }>(tx, sql`select fee_vnd::int as fee from course_fee where course_id = ${c.id}`);
    });
    expect(fees).toHaveLength(2);
    expect(new Set(fees.map((f) => f.fee)).size).toBe(1);
  });

  it("removing an offer needs its fee deleted first (23503 otherwise)", async () => {
    const c = multiBranch;
    const blocked = await failsIn(ctx("owner"), sql`delete from course_branch where course_id = ${c.id} and branch_id = ${B2}`);
    expect(blocked.code).toBe("23503");
    expect(blocked.message).toMatch(/course_fee_course_branch_fk/);
    const removed = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`delete from course_fee where course_id = ${c.id} and branch_id = ${B2}`);
      return rows(tx, sql`delete from course_branch where course_id = ${c.id} and branch_id = ${B2} returning branch_id`);
    });
    expect(removed).toEqual([{ branch_id: B2 }]);
  });
});

describe("(d) deactivate, never delete a used course", () => {
  it(`owner and the manager of a branch-1-only course set status '${INACTIVE}'`, async () => {
    expect(COURSE_STATUSES).toEqual(["active", "retired"]);
    for (const [role, id] of [
      ["owner", multiBranch.id],
      ["branch_manager", branchOneOnly.id],
    ] as const) {
      const r = await inRolledBack(ctx(role), (tx) =>
        rows(tx, sql`update course set status = ${INACTIVE}, version = version + 1 where id = ${id} returning status`),
      );
      expect(r, role).toEqual([{ status: INACTIVE }]);
    }
  });

  it("a course with enrolments cannot be deleted, even by the owner without offers (enrolment_course_fk)", async () => {
    const id = randomUUID();
    const student = rec.students.find((s) => s.branchId === B1)!;
    const err = await failsIn(
      ctx("owner"),
      insertCourse(id),
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
          values (${A.id}, ${B1}, ${student.id}, ${id}, '2026-12-01', 24)`,
      sql`delete from course where id = ${id}`,
    );
    expect(err.code).toBe("23503");
    expect(err.message).toMatch(/enrolment_course_fk/);
    // A seed course with offers: the offers block first (no cascade), then classes and enrolments.
    const seed = await failsIn(ctx("owner"), sql`delete from course where id = ${branchOneOnly.id}`);
    expect(seed.code).toBe("23503");
  });
});

describe("(e) other roles", () => {
  const readers: StaffRole[] = ["hr", "teacher", "sales", "accountant"];

  it.each(readers)("%s reads courses and offers; fees only with tuition rights", async (role) => {
    const r = await inRolledBack(ctx(role), async (tx) => ({
      courses: (await rows(tx, sql`select id from course`)).length,
      offers: (await rows(tx, sql`select course_id from course_branch`)).length,
      fees: await rows<{ branch_id: string }>(tx, sql`select branch_id from course_fee`),
    }));
    expect(r.courses).toBe(rec.courses.length);
    expect(r.offers).toBe(rec.courses.reduce((n, c) => n + c.branchIds.length, 0));
    const own = ctx(role).branchIds;
    const expected = ["sales", "accountant"].includes(role)
      ? rec.courses.reduce((n, c) => n + c.branchIds.filter((b) => own.includes(b)).length, 0)
      : 0;
    expect(r.fees).toHaveLength(expected);
  });

  it.each(readers)("%s cannot create, edit, deactivate, offer or delete a course", async (role) => {
    expect((await failsIn(ctx(role), insertCourse(randomUUID()))).code).toBe("42501");
    expect((await failsIn(ctx(role), offer(branchOneOnly.id, B2))).code).toBe("42501");
    const writes = await inRolledBack(ctx(role), async (tx) => [
      await rows(tx, sql`update course set name = 'x' returning id`),
      await rows(tx, sql`update course set status = ${INACTIVE} returning id`),
      await rows(tx, sql`delete from course_branch returning course_id`),
      await rows(tx, sql`delete from course returning id`),
      await rows(tx, sql`update course_fee set fee_vnd = 1 returning 1`),
    ]);
    expect(writes).toEqual([[], [], [], [], []]);
    expect((await failsIn(ctx(role), setFee(multiBranch.id, B2, 1, ctx(role).userId!))).code).toBe("42501");
  });

  it("a course of another tenant is invisible (not found)", async () => {
    const other = B.records.courses[0].id;
    const r = await inRolledBack(ctx("owner"), async (tx) => [
      await rows(tx, sql`select id from course where id = ${other}`),
      await rows(tx, sql`update course set name = 'x' where id = ${other} returning id`),
    ]);
    expect(r).toEqual([[], []]);
  });
});

describe("course audit actions", () => {
  it("course.updated stores the field names; field values are refused", async () => {
    const data = await inRolledBack(ctx("branch_manager"), async (tx) => {
      await writeAudit(tx, {
        action: "course.updated",
        entityType: "course",
        entityId: branchOneOnly.id,
        metadata: { fields: ["name", "status"] },
      });
      await expect(
        writeAudit(tx, {
          action: "course.updated",
          entityType: "course",
          entityId: branchOneOnly.id,
          metadata: { fields: ["name"], name: "Khoá mới" } as never,
        }),
      ).rejects.toThrow(/not allowed: name/);
      return rows<{ data: unknown }>(tx, sql`select data from audit_log where action = 'course.updated'`);
    });
    expect(data).toEqual([{ data: { fields: ["name", "status"] } }]);
  });
});

describe("rollback of 0013 (drizzle/down/0013_course_catalogue.sql)", () => {
  const downSql = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/down/0013_course_catalogue.sql"), "utf8");
  const ownerSql = () => postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });

  /** Runs fn in one owner transaction that is always rolled back; returns fn's result or its error. */
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = ownerSql();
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

  it("restores the 0012 action list", async () => {
    const def = await ownerRolledBack(async (tx) => {
      // Other test files commit audit rows with actions of later migrations (e.g. import.undone from
      // syllabus-import-service); the down script restores an older action list, so the log is
      // cleared inside this rolled-back transaction.
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
        DELETE FROM audit_log`);
      await tx.unsafe(downSql);
      const [r] = await tx<{ def: string }[]>`select pg_get_constraintdef(oid) as def from pg_constraint
        where conrelid = 'public.audit_log'::regclass and conname = 'audit_log_action_check'`;
      return r.def;
    });
    expect(def).toEqual(expect.stringContaining("import.student_filled"));
    expect(def).not.toEqual(expect.stringContaining("course."));
  });

  it("refuses while course audit entries exist", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, data)
               values (${A.id}, 'system', 'course.fee_changed', 'course', ${multiBranch.id}, '{"newFeeVnd":1}')`;
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0013/);
  });
});
