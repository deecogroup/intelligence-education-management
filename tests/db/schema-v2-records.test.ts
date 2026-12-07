// Schema v2 part 1 (issue #25): records, portal identity and auth sessions. Runs as the APP role.
// The generic checks (forced RLS, tenant_id NOT NULL, tenant-led index, no rows without context,
// no rows from the other tenant) run for these tables in tenancy.test.ts automatically.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { contextCanSeeTuition, listCourses, listStudentEnrolments } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;

/** Context of a seed user: owners get every branch, others their user_branch rows. */
function ctx(role: StaffRole, overrides: Partial<RequestContext> = {}, t = A): RequestContext {
  const u = user(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...overrides,
  };
}
/** Signed-in staff with access to branch 1 only (the seed branch manager). */
const branchOneOnly = () => ctx("branch_manager");
const preSignIn = (t = A): RequestContext => ({ tenantId: t.id, userId: null, role: null, branchIds: [] });

let app: { db: Db; close: () => Promise<void> };

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
const count = async (tx: Tx, query: ReturnType<typeof sql>) =>
  (await rows<{ n: number }>(tx, query))[0].n;

async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the query to fail");
}

class Rollback extends Error {}
/** Run `fn` inside withTenant and roll back, so tests leave the seed intact. */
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
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) =>
  pgError(inRolledBack(c, (tx) => tx.execute(q)));

// Seed rows used below (deterministic ids, see scripts/db/seed-data.mts).
const rec = A.records;
const studentIn = (branchId: string) => rec.students.find((s) => s.branchId === branchId)!;
const enrolmentIn = (branchId: string) => rec.enrolments.find((e) => e.branchId === branchId)!;
const job = rec.importJob.job;
const allBranchIds = () => A.branches.map((b) => b.id);

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

const V2_TABLES = [
  "student",
  "guardian",
  "student_guardian",
  "consent_record",
  "course",
  "course_fee",
  "course_branch",
  "enrolment",
  "enrolment_price",
  "import_job",
  "import_mapping",
  "import_row",
  "portal_account",
  "portal_account_student",
  "one_time_code",
  "session",
  "user_credential",
];
/** Table-level grants that differ from the full S I U D set. */
const NARROW_GRANTS: Record<string, string> = {
  consent_record: "INSERT,SELECT", // append-only
  enrolment_price: "INSERT,SELECT", // append-only money (ADR 0005)
  enrolment: "DELETE,INSERT,SELECT", // UPDATE is column-level, below
  course_branch: "DELETE,INSERT,SELECT", // key columns only
  portal_account_student: "DELETE,INSERT,SELECT", // key columns only
};

describe("schema v2 part 1 tables", () => {
  it("exist with tenant_id and grants for the app role (append-only tables narrower)", async () => {
    const r = await withTenant(
      ctx("owner"),
      (tx) =>
        rows<{ table_name: string; privs: string }>(
          tx,
          sql`select table_name, string_agg(privilege_type, ',' order by privilege_type) as privs
              from information_schema.role_table_grants
              where grantee = 'iem_app' and table_schema = 'public'
                and table_name in ${sql.raw(`(${V2_TABLES.map((t) => `'${t}'`).join(", ")})`)}
              group by table_name`,
        ),
      app.db,
    );
    const privs = Object.fromEntries(r.map((x) => [x.table_name, x.privs]));
    for (const t of V2_TABLES) {
      expect(privs[t], t).toBe(NARROW_GRANTS[t] ?? "DELETE,INSERT,SELECT,UPDATE");
    }
  });

  it("enrolment is updatable only in status, start date and bookkeeping columns", async () => {
    const r = await withTenant(
      ctx("owner"),
      (tx) =>
        rows<{ column_name: string }>(
          tx,
          sql`select column_name from information_schema.column_privileges
              where grantee = 'iem_app' and table_name = 'enrolment' and privilege_type = 'UPDATE'
              order by column_name`,
        ),
      app.db,
    );
    expect(r.map((x) => x.column_name)).toEqual(["start_date", "status", "updated_at", "version"]);
  });
});

describe("branch-scoped tables (criterion 2): a branch-1 user and branch 2", () => {
  const tables = ["student", "enrolment", "import_job", "import_row", "import_mapping"] as const;

  it("selects return only rows of allowed branches", async () => {
    await withTenant(
      branchOneOnly(),
      async (tx) => {
        for (const t of tables) {
          const q = (b: string) =>
            sql`select count(*)::int as n from ${sql.identifier(t)} where branch_id = ${b}`;
          expect(await count(tx, q(B2)), `${t} in branch 2`).toBe(0);
          expect(await count(tx, q(B1)), `${t} in branch 1`).toBeGreaterThan(0);
        }
      },
      app.db,
    );
    // The owner sees both branches.
    const both = await withTenant(
      ctx("owner"),
      (tx) => count(tx, sql`select count(distinct branch_id)::int as n from student`),
      app.db,
    );
    expect(both).toBe(2);
  });

  const s1 = () => studentIn(B1);
  const inserts: Record<(typeof tables)[number], (branch: string) => ReturnType<typeof sql>> = {
    student: (b) =>
      sql`insert into student (tenant_id, branch_id, student_code, full_name)
          values (${A.id}, ${b}, ${`T-${b.slice(-4)}`}, 'Học viên thử (Mẫu)')`,
    enrolment: (b) =>
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${b}, ${s1().id}, ${rec.courses[0].id}, '2026-12-01')`,
    import_job: (b) =>
      sql`insert into import_job (tenant_id, branch_id, created_by, file_key, file_name, headers)
          values (${A.id}, ${b}, ${user("branch_manager").id}, 'k', 'f.xlsx', array['A'])`,
    import_row: (b) =>
      sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data)
          values (${A.id}, ${b}, ${job.id}, 999, '{}'::jsonb)`,
    import_mapping: (b) =>
      sql`insert into import_mapping (tenant_id, branch_id, header_signature, headers, mapping, updated_by)
          values (${A.id}, ${b}, 'sig-test', array['A'], '[null]'::jsonb, ${user("branch_manager").id})`,
  };

  for (const t of tables) {
    it(`${t}: insert into the allowed branch works, into another branch fails`, async () => {
      const ok = await inRolledBack(branchOneOnly(), (tx) => tx.execute(inserts[t](B1)));
      expect(ok).toBeDefined();
      expect(await failsIn(branchOneOnly(), inserts[t](B2))).toMatch(/row-level security/);
    });

    it(`${t}: cannot move a row to another branch or touch the other branch's rows`, async () => {
      expect(
        await failsIn(
          branchOneOnly(),
          sql`update ${sql.identifier(t)} set branch_id = ${B2} where branch_id = ${B1}`,
        ),
        // enrolment.branch_id is not updatable at all (column-level grant).
      ).toMatch(t === "enrolment" ? /permission denied/ : /row-level security/);
      const touched = await inRolledBack(branchOneOnly(), async (tx) => {
        const u = await rows(
          tx,
          sql`update ${sql.identifier(t)} set updated_at = now() where branch_id = ${B2} returning 1`,
        );
        const d = await rows(
          tx,
          sql`delete from ${sql.identifier(t)} where branch_id = ${B2} returning 1`,
        );
        return u.length + d.length;
      });
      expect(touched).toBe(0);
    });
  }
});

describe("student records are closed to teacher and HR", () => {
  const recordTables = [
    "student",
    "guardian",
    "student_guardian",
    "consent_record",
    "import_job",
    "import_mapping",
    "import_row",
    "portal_account",
    "portal_account_student",
  ];

  for (const role of ["teacher", "hr"] as const) {
    it(`${role} reads no records rows, even with every branch`, async () => {
      await withTenant(
        ctx(role, { branchIds: A.branches.map((b) => b.id) }),
        async (tx) => {
          for (const t of recordTables) {
            expect(await count(tx, sql`select count(*)::int as n from ${sql.identifier(t)}`), t).toBe(0);
          }
          // The catalogue itself is not restricted.
          expect(await count(tx, sql`select count(*)::int as n from course`)).toBe(rec.courses.length);
        },
        app.db,
      );
    });

    it(`${role} cannot write a student or a guardian`, async () => {
      const c = ctx(role, { branchIds: A.branches.map((b) => b.id) });
      expect(
        await failsIn(
          c,
          sql`insert into student (tenant_id, branch_id, student_code, full_name)
              values (${A.id}, ${B1}, 'T-1', 'x')`,
        ),
      ).toMatch(/row-level security/);
      expect(
        await failsIn(
          c,
          sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'x', '0100999999')`,
        ),
      ).toMatch(/row-level security/);
    });
  }

  for (const role of ["owner", "branch_manager", "accountant", "sales"] as const) {
    it(`${role} reads students of its branches`, async () => {
      const c = ctx(role);
      const n = await withTenant(c, (tx) => count(tx, sql`select count(*)::int as n from student`), app.db);
      const expected = rec.students.filter((s) => c.branchIds.includes(s.branchId)).length;
      expect(n).toBe(expected);
      expect(n).toBeGreaterThan(0);
    });
  }
});

describe("enrolments are readable by every staff role in its branches (ADR 0006 §2)", () => {
  for (const role of ["teacher", "hr"] as const) {
    it(`${role} lists enrolments of its branches but cannot write them`, async () => {
      const c = ctx(role);
      const n = await withTenant(c, (tx) => count(tx, sql`select count(*)::int as n from enrolment`), app.db);
      expect(n).toBe(rec.enrolments.filter((e) => c.branchIds.includes(e.branchId)).length);
      expect(n).toBeGreaterThan(0);
      const e = enrolmentIn(B1);
      expect(
        await failsIn(
          c,
          sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
              values (${A.id}, ${B1}, ${e.studentId}, ${e.courseId}, '2026-12-01')`,
        ),
      ).toMatch(/row-level security/);
      const touched = await inRolledBack(c, async (tx) => {
        const u = await rows(tx, sql`update enrolment set status = 'finished' where id = ${e.id} returning 1`);
        const d = await rows(tx, sql`delete from enrolment where id = ${e.id} returning 1`);
        return u.length + d.length;
      });
      expect(touched).toBe(0);
    });
  }
});

describe("restricted money: course fees and agreed prices (criterion 8)", () => {

  for (const role of ["teacher", "hr"] as const) {
    it(`${role} cannot read course fees or agreed prices, directly or through slice A`, async () => {
      const c = ctx(role, { branchIds: allBranchIds() });
      await withTenant(
        c,
        async (tx) => {
          expect(await count(tx, sql`select count(*)::int as n from course_fee`)).toBe(0);
          expect(await count(tx, sql`select count(*)::int as n from enrolment_price`)).toBe(0);
          expect(await contextCanSeeTuition(tx, B1)).toBe(false);
          const courses = await listCourses(tx, B1);
          expect(courses).toHaveLength(rec.courses.filter((x) => x.branchIds.includes(B1)).length);
          expect(courses.every((x) => x.feeVnd === null)).toBe(true);
          const list = await listStudentEnrolments(tx, enrolmentIn(B1).studentId);
          expect(list.length).toBeGreaterThan(0);
          expect(list.every((x) => x.agreedPriceVnd === null)).toBe(true);
        },
        app.db,
      );
    });

    it(`${role} cannot write a fee or a price`, async () => {
      const c = ctx(role, { branchIds: allBranchIds() });
      const e = enrolmentIn(B1);
      expect(
        await failsIn(
          c,
          sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd)
              values (${A.id}, ${B1}, ${e.id}, 1, 1)`,
        ),
      ).toMatch(/row-level security/);
      const touched = await inRolledBack(c, (tx) =>
        rows(tx, sql`update course_fee set fee_vnd = fee_vnd + 1 returning 1`),
      );
      expect(touched).toHaveLength(0);
    });
  }

  it("a context without a staff role (pre-sign-in, system job) sees no fees or prices", async () => {
    const r = await withTenant(
      { ...preSignIn(), branchIds: allBranchIds() },
      async (tx) => ({
        fees: await count(tx, sql`select count(*)::int as n from course_fee`),
        prices: await count(tx, sql`select count(*)::int as n from enrolment_price`),
      }),
      app.db,
    );
    expect(r).toEqual({ fees: 0, prices: 0 });
  });

  for (const role of ["owner", "branch_manager", "accountant", "sales"] as const) {
    it(`${role} reads fees and agreed prices of its branches only`, async () => {
      const c = ctx(role);
      await withTenant(
        c,
        async (tx) => {
          for (const b of A.branches.map((x) => x.id)) {
            const courses = await listCourses(tx, b);
            const offered = rec.courses.filter((x) => x.branchIds.includes(b));
            expect(courses).toHaveLength(offered.length);
            const allowed = c.branchIds.includes(b);
            expect(await contextCanSeeTuition(tx, b)).toBe(allowed);
            expect(courses.map((x) => x.feeVnd).sort()).toEqual(
              allowed ? offered.map((x) => x.feeVnd).sort() : offered.map(() => null),
            );
          }
          const visible = rec.enrolments.filter((e) => c.branchIds.includes(e.branchId));
          expect(await count(tx, sql`select count(*)::int as n from enrolment_price`)).toBe(visible.length);
          const e = visible[0];
          const list = await listStudentEnrolments(tx, e.studentId);
          expect(list.find((x) => x.id === e.id)?.agreedPriceVnd).toBe(e.agreedPriceVnd);
        },
        app.db,
      );
    });
  }

  it("a branch manager of branch 1 cannot read prices of a branch-2 enrolment, even by id", async () => {
    const e = enrolmentIn(B2);
    const n = await withTenant(
      branchOneOnly(),
      (tx) => count(tx, sql`select count(*)::int as n from enrolment_price where enrolment_id = ${e.id}`),
      app.db,
    );
    expect(n).toBe(0);
  });

  it("only the owner may set or change a course fee (defaults row 30)", async () => {
    const courseId = rec.courses[0].id;
    for (const role of ["branch_manager", "accountant", "sales"] as const) {
      // Updates and deletes match no rows; inserts are rejected.
      const touched = await inRolledBack(ctx(role), async (tx) => {
        const u = await rows(tx, sql`update course_fee set fee_vnd = fee_vnd + 1 where course_id = ${courseId} returning 1`);
        const d = await rows(tx, sql`delete from course_fee where course_id = ${courseId} returning 1`);
        return u.length + d.length;
      });
      expect(touched, role).toBe(0);
      const branchId = ctx(role).branchIds[0];
      const message = await pgError(
        inRolledBack(ctx(role), async (tx) => {
          const [c] = await rows<{ id: string }>(
            tx,
            sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
                values (${A.id}, 'Khóa thử (Mẫu)', 'sessions', 10, 60) returning id`,
          );
          await tx.execute(
            sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${branchId})`,
          );
          await tx.execute(
            sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd) values (${A.id}, ${c.id}, ${branchId}, 1000000)`,
          );
        }),
      );
      expect(message, role).toMatch(/row-level security/);
    }
    const updated = await inRolledBack(ctx("owner"), (tx) =>
      rows(tx, sql`update course_fee set fee_vnd = fee_vnd + 100000 where course_id = ${courseId} returning 1`),
    );
    expect(updated).toHaveLength(rec.courses[0].branchIds.length);
  });

  it("a fee exists only where the course is offered", async () => {
    const c = rec.courses.find((x) => x.branchIds.length === 1)!;
    const other = A.branches.map((b) => b.id).find((b) => !c.branchIds.includes(b))!;
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd) values (${A.id}, ${c.id}, ${other}, 1)`,
      ),
    ).toMatch(/course_fee_course_branch_fk/);
  });

  it("changing a fee leaves existing agreed prices untouched", async () => {
    const e = rec.enrolments.find((x) => x.courseId === rec.courses[0].id)!;
    const price = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update course_fee set fee_vnd = fee_vnd * 2 where course_id = ${e.courseId}`);
      return (await listStudentEnrolments(tx, e.studentId)).find((x) => x.id === e.id)?.agreedPriceVnd;
    });
    expect(price).toBe(e.agreedPriceVnd);
  });
});

describe("agreed price: append-only revisions, changes by the owner only (defaults row 21)", () => {
  const e = () => enrolmentIn(B1);
  const addRevision = (revision: number, price: number) =>
    sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd)
        values (${A.id}, ${B1}, ${e().id}, ${revision}, ${price})`;

  it("price rows cannot be updated or deleted by anyone, the owner included", async () => {
    for (const q of [
      sql`update enrolment_price set agreed_price_vnd = agreed_price_vnd - 1`,
      sql`delete from enrolment_price`,
    ]) {
      expect(await failsIn(ctx("owner"), q)).toMatch(/permission denied/);
    }
  });

  for (const role of ["branch_manager", "accountant", "sales"] as const) {
    it(`${role} cannot add a revision (change an agreed price)`, async () => {
      const c = ctx(role, { branchIds: allBranchIds() });
      expect(await failsIn(c, addRevision(2, 1234000))).toMatch(
        /only the owner may change an enrolment agreed price/,
      );
    });
  }

  it("a branch manager can record the first price of a new enrolment in its branch", async () => {
    const r = await inRolledBack(branchOneOnly(), async (tx) => {
      const [n] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${e().studentId}, ${e().courseId}, '2026-12-01') returning id`,
      );
      return rows(
        tx,
        sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, agreed_price_vnd)
            values (${A.id}, ${B1}, ${n.id}, 1500000) returning 1`,
      );
    });
    expect(r).toHaveLength(1);
  });

  it("the owner can add the next revision, which becomes the current price; revisions are consecutive", async () => {
    const current = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(addRevision(2, 1234000));
      return (await listStudentEnrolments(tx, e().studentId)).find((x) => x.id === e().id)?.agreedPriceVnd;
    });
    expect(current).toBe(1234000);
    expect(await failsIn(ctx("owner"), addRevision(3, 1))).toMatch(/revisions must be consecutive/);
    expect(await failsIn(ctx("owner"), addRevision(1, 1))).toMatch(/enrolment_price_tenant_enrolment_revision_key/);
  });

  it("a price row carries its enrolment's branch", async () => {
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd)
            values (${A.id}, ${B2}, ${e().id}, 2, 1)`,
      ),
    ).toMatch(/enrolment_price_enrolment_fk/);
  });

  it("deleting an enrolment (import undo) removes its price rows", async () => {
    const n = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`delete from import_row where enrolment_id = ${e().id}`);
      await tx.execute(sql`delete from enrolment where id = ${e().id}`);
      return count(tx, sql`select count(*)::int as n from enrolment_price where enrolment_id = ${e().id}`);
    });
    expect(n).toBe(0);
  });

  it("a branch manager can still update an enrolment's status", async () => {
    const r = await inRolledBack(branchOneOnly(), (tx) =>
      rows(tx, sql`update enrolment set status = 'finished', version = version + 1 where id = ${e().id} returning 1`),
    );
    expect(r).toHaveLength(1);
  });
});

describe("consent_record (criterion 5)", () => {
  const s = () => rec.students[0];
  const g = () => rec.studentGuardians.find((l) => l.studentId === s().id)!.guardianId;

  it("is append-only for the app: INSERT and SELECT work, UPDATE, DELETE and TRUNCATE do not", async () => {
    const n = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(
        sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
            values (${A.id}, ${s().id}, ${g()}, 'portal', 'granted', 'staff', ${user("owner").id})`,
      );
      return count(tx, sql`select count(*)::int as n from consent_record where student_id = ${s().id} and scope = 'portal'`);
    });
    expect(n).toBe(1);
    for (const q of [
      sql`update consent_record set decision = 'granted'`,
      sql`delete from consent_record`,
      sql`truncate consent_record`,
    ]) {
      expect(await failsIn(ctx("owner"), q)).toMatch(/permission denied/);
    }
  });

  it("never comes from an import, and staff entries name who recorded them", async () => {
    const insert = (source: string, by: string | null) =>
      sql`insert into consent_record (tenant_id, student_id, scope, decision, source, recorded_by_user_id)
          values (${A.id}, ${s().id}, 'messages', 'granted', ${source}, ${by})`;
    expect(await failsIn(ctx("owner"), insert("import", user("owner").id))).toMatch(/consent_record_source_check/);
    expect(await failsIn(ctx("owner"), insert("staff", null))).toMatch(/consent_record_recorded_by_check/);
  });

  it("a student without rows reads as 'consent not yet recorded'", async () => {
    const withoutConsent = rec.students.find((x) => !rec.consents.some((c) => c.studentId === x.id))!;
    const n = await withTenant(
      ctx("owner"),
      (tx) => count(tx, sql`select count(*)::int as n from consent_record where student_id = ${withoutConsent.id}`),
      app.db,
    );
    expect(n).toBe(0);
  });
});

describe("guardians and student links (criteria 3 and 4)", () => {
  it("guardian phone is stored normalised and unique per tenant", async () => {
    const phone = rec.guardians[0].phone;
    expect(
      await failsIn(ctx("owner"), sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'x', ${phone})`),
    ).toMatch(/guardian_tenant_phone_key/);
    expect(
      await failsIn(ctx("owner"), sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'x', '+84 100 999 999')`),
    ).toMatch(/guardian_phone_check/);
    // The same number may exist in another center.
    const other = await inRolledBack(ctx("owner", {}, B), (tx) =>
      rows(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${B.id}, 'x', ${phone}) returning 1`),
    );
    expect(other).toHaveLength(1);
  });

  it("a guardian can be linked to several students, with one primary contact per student", async () => {
    const [s1, s2] = rec.students;
    const g = rec.guardians[rec.guardians.length - 1];
    const linked = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(
        sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
            values (${A.id}, ${s1.id}, ${g.id}, 'grandmother'), (${A.id}, ${s2.id}, ${g.id}, 'grandmother')`,
      );
      return count(tx, sql`select count(*)::int as n from student_guardian where guardian_id = ${g.id}`);
    });
    expect(linked).toBeGreaterThanOrEqual(2);
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
            values (${A.id}, ${s1.id}, ${g.id}, 'grandmother', true)`,
      ),
    ).toMatch(/student_guardian_tenant_student_primary_key/);
  });

  it("student code is unique per tenant; status and leaving reason are checked", async () => {
    const s = rec.students[0];
    const insert = (code: string, status: string, reason: string | null) =>
      sql`insert into student (tenant_id, branch_id, student_code, full_name, status, leaving_reason)
          values (${A.id}, ${s.branchId}, ${code}, 'x', ${status}, ${reason})`;
    expect(await failsIn(ctx("owner"), insert(s.studentCode, "lead", null))).toMatch(/student_tenant_code_key/);
    expect(await failsIn(ctx("owner"), insert("T-2", "active", null))).toMatch(/student_status_check/);
    expect(await failsIn(ctx("owner"), insert("T-3", "enrolled", "moved"))).toMatch(/student_leaving_reason_check/);
    expect(await failsIn(ctx("owner"), insert("T-4", "left", "bored"))).toMatch(/student_leaving_reason_check/);
  });
});

describe("courses and enrolments (criterion 6)", () => {
  it("course length matches its billing unit", async () => {
    const insert = (unit: string, sessions: number | null, months: number | null) =>
      sql`insert into course (tenant_id, name, billing_unit, session_count, month_count, session_minutes)
          values (${A.id}, ${`Thử ${unit}`}, ${unit}, ${sessions}, ${months}, 90)`;
    expect(await failsIn(ctx("owner"), insert("sessions", null, 3))).toMatch(/course_length_check/);
    expect(await failsIn(ctx("owner"), insert("months", 24, null))).toMatch(/course_length_check/);
    const ok = await inRolledBack(ctx("owner"), (tx) => tx.execute(insert("months", null, 3)));
    expect(ok).toBeDefined();
  });

  it("an enrolment cannot point at another tenant's student or course (composite keys)", async () => {
    const bStudent = B.records.students[0];
    const bCourse = B.records.courses[0];
    const insert = (studentId: string, courseId: string) =>
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${studentId}, ${courseId}, '2026-12-01')`;
    expect(await failsIn(ctx("owner"), insert(bStudent.id, rec.courses[0].id))).toMatch(/enrolment_student_fk/);
    expect(await failsIn(ctx("owner"), insert(studentIn(B1).id, bCourse.id))).toMatch(/foreign key/);
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
            values (${A.id}, ${studentIn(B1).id}, ${B.records.guardians[0].id}, 'mother')`,
      ),
    ).toMatch(/foreign key/);
  });

  it("an imported enrolment keeps its import job; a manual one cannot carry one", async () => {
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, import_job_id)
            values (${A.id}, ${B1}, ${studentIn(B1).id}, ${rec.courses[0].id}, '2026-12-01', 'manual', ${job.id})`,
      ),
    ).toMatch(/enrolment_import_job_check/);
  });
});

describe("portal identity and sessions (criterion 7)", () => {
  const pa = rec.portalAccount;

  it("before sign-in, the portal account can be found by phone; teachers cannot see it", async () => {
    const found = await withTenant(
      preSignIn(),
      (tx) => rows<{ id: string }>(tx, sql`select id from portal_account where phone = ${pa.phone}`),
      app.db,
    );
    expect(found).toEqual([{ id: pa.id }]);
    const teacher = await withTenant(
      ctx("teacher"),
      (tx) => count(tx, sql`select count(*)::int as n from portal_account`),
      app.db,
    );
    expect(teacher).toBe(0);
    const otherCenter = await withTenant(
      preSignIn(B),
      (tx) => count(tx, sql`select count(*)::int as n from portal_account where phone = ${pa.phone}`),
      app.db,
    );
    expect(otherCenter).toBe(0);
  });

  it("a portal account belongs to exactly one guardian or student", async () => {
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into portal_account (tenant_id, kind, guardian_id, student_id, phone)
            values (${A.id}, 'guardian', ${rec.guardians[1].id}, ${rec.students[1].id}, '0100999998')`,
      ),
    ).toMatch(/portal_account_holder_check/);
  });

  const insertSession = (userId: string | null, portalAccountId: string | null, method = "otp_sms") =>
    sql`insert into session (token_hash, tenant_id, user_id, portal_account_id, auth_method, idle_expires_at, expires_at)
        values (md5(random()::text), ${A.id}, ${userId}, ${portalAccountId}, ${method},
                now() + interval '1 day', now() + interval '30 days')`;

  it("session references a staff user or a portal account, never both or neither", async () => {
    expect(await failsIn(preSignIn(), insertSession(null, null))).toMatch(/session_subject_check/);
    expect(await failsIn(preSignIn(), insertSession(user("owner").id, pa.id))).toMatch(/session_subject_check/);
    expect(await failsIn(preSignIn(), insertSession(null, pa.id, "password"))).toMatch(/session_password_staff_check/);
    const ok = await inRolledBack(preSignIn(), async (tx) => {
      await tx.execute(insertSession(user("owner").id, null, "password"));
      await tx.execute(insertSession(null, pa.id));
      return count(tx, sql`select count(*)::int as n from session where expires_at > now()`);
    });
    expect(ok).toBe(2);
  });

  it("a session cannot reference another tenant's user", async () => {
    expect(await failsIn(preSignIn(), insertSession(user("owner", B).id, null, "password"))).toMatch(/foreign key/);
  });

  it("one-time codes store a normalised phone", async () => {
    expect(
      await failsIn(
        preSignIn(),
        sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
            values (${A.id}, '100123456', 'h', 'sms', now() + interval '5 minutes')`,
      ),
    ).toMatch(/one_time_code_phone_check/);
  });
});

// ---------------------------------------------------------------------------------------------
// Review of PR #51: each block reproduces an attack as the app role and checks it now fails.
// ---------------------------------------------------------------------------------------------

/** Run several statements in one rolled-back transaction; returns the first error message. */
const firstErrorIn = (c: RequestContext, ...qs: ReturnType<typeof sql>[]) =>
  pgError(
    inRolledBack(c, async (tx) => {
      for (const q of qs) await tx.execute(q);
    }),
  );
const allBranches = (role: StaffRole) => ctx(role, { branchIds: allBranchIds() });
const multiBranchCourse = () => rec.courses.find((c) => c.branchIds.length > 1)!;
const branchOnlyCourse = (b: string) =>
  rec.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === b)!;

describe("B1: course and course_branch writes follow defaults row 30", () => {
  const newCourse = sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
      values (${A.id}, 'Khóa thử (Mẫu)', 'sessions', 10, 60) returning id`;

  for (const role of ["teacher", "hr", "sales", "accountant"] as const) {
    it(`${role} cannot create, edit or delete a course or an offer, even with every branch`, async () => {
      const c = allBranches(role);
      const course = branchOnlyCourse(B1);
      expect(await failsIn(c, newCourse)).toMatch(/row-level security/);
      expect(
        await failsIn(
          c,
          sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${course.id}, ${B2})`,
        ),
      ).toMatch(/row-level security/);
      const touched = await inRolledBack(c, async (tx) => {
        const u = await rows(tx, sql`update course set name = name || ' x' returning 1`);
        const d1 = await rows(tx, sql`delete from course_branch returning 1`);
        const d2 = await rows(tx, sql`delete from course returning 1`);
        return u.length + d1.length + d2.length;
      });
      expect(touched).toBe(0);
    });
  }

  it("a pre-sign-in context cannot write the catalogue", async () => {
    expect(await failsIn({ ...preSignIn(), branchIds: allBranchIds() }, newCourse)).toMatch(/row-level security/);
  });

  it("a branch manager edits a course offered only at its branches, not a multi-branch or other-branch one", async () => {
    const mine = branchOnlyCourse(B1);
    const shared = multiBranchCourse();
    const theirs = branchOnlyCourse(B2);
    const r = await inRolledBack(branchOneOnly(), async (tx) => ({
      mine: await rows(tx, sql`update course set level = 'X' where id = ${mine.id} returning 1`),
      shared: await rows(tx, sql`update course set level = 'X' where id = ${shared.id} returning 1`),
      theirs: await rows(tx, sql`update course set level = 'X' where id = ${theirs.id} returning 1`),
      dropShared: await rows(
        tx,
        sql`delete from course_branch where course_id = ${shared.id} and branch_id = ${B1} returning 1`,
      ),
    }));
    expect(r.mine).toHaveLength(1);
    expect(r.shared).toHaveLength(0);
    expect(r.theirs).toHaveLength(0);
    expect(r.dropShared).toHaveLength(0);
    // Offering another branch's course at its own branch would make it a multi-branch course.
    expect(
      await failsIn(
        branchOneOnly(),
        sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${theirs.id}, ${B1})`,
      ),
    ).toMatch(/row-level security/);
  });

  it("a branch manager can create a course and offer it at its branch, not at another", async () => {
    const r = await inRolledBack(branchOneOnly(), async (tx) => {
      const [c] = await rows<{ id: string }>(tx, newCourse);
      return rows(
        tx,
        sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${B1}) returning 1`,
      );
    });
    expect(r).toHaveLength(1);
    const message = await pgError(
      inRolledBack(branchOneOnly(), async (tx) => {
        const [c] = await rows<{ id: string }>(tx, newCourse);
        await tx.execute(
          sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${B2})`,
        );
      }),
    );
    expect(message).toMatch(/row-level security/);
  });

  it("a branch manager cannot delete an offer that has a fee (no cascade into the owner-only fee)", async () => {
    const mine = branchOnlyCourse(B1);
    expect(
      await failsIn(
        branchOneOnly(),
        sql`delete from course_branch where course_id = ${mine.id} and branch_id = ${B1}`,
      ),
    ).toMatch(/course_fee_course_branch_fk/);
    // Nor through the course: its offers are not cascaded either.
    expect(await failsIn(branchOneOnly(), sql`delete from course where id = ${mine.id}`)).toMatch(
      /course_branch_course_fk|enrolment_course_fk/,
    );
  });

  it("the owner removes an offer by deleting the fee first", async () => {
    const mine = branchOnlyCourse(B1);
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`delete from course_fee where course_id = ${mine.id} and branch_id = ${B1}`);
      return rows(tx, sql`delete from course_branch where course_id = ${mine.id} and branch_id = ${B1} returning 1`);
    });
    expect(r).toHaveLength(1);
  });
});

describe("B2: only the owner deletes an enrolment, except while undoing an import (rows 18, 21)", () => {
  const manualIn = (b: string) => rec.enrolments.find((e) => e.branchId === b && e.source === "manual")!;
  const imported = () => rec.enrolments.find((e) => e.source === "import")!;

  for (const [role, c] of [
    ["branch_manager", () => branchOneOnly()],
    ["sales", () => ctx("sales")],
    ["accountant", () => ctx("accountant")],
  ] as const) {
    it(`${role} cannot delete a manual enrolment to re-enter it at another price`, async () => {
      const e = manualIn(c().branchIds[0]);
      const r = await inRolledBack(c(), async (tx) => ({
        deleted: await rows(tx, sql`delete from enrolment where id = ${e.id} returning 1`),
        prices: await count(tx, sql`select count(*)::int as n from enrolment_price where enrolment_id = ${e.id}`),
      }));
      expect(r.deleted).toHaveLength(0);
      expect(r.prices).toBe(1);
      // Re-entering the same id is refused too: the row is still there.
      expect(
        await firstErrorIn(
          c(),
          sql`delete from enrolment where id = ${e.id}`,
          sql`insert into enrolment (id, tenant_id, branch_id, student_id, course_id, start_date)
              values (${e.id}, ${A.id}, ${e.branchId}, ${e.studentId}, ${e.courseId}, '2026-12-01')`,
        ),
      ).toMatch(/enrolment_pkey/);
    });
  }

  it("a branch manager can delete an imported enrolment (import undo), with its price rows", async () => {
    const e = imported();
    expect(e.branchId).toBe(B1);
    const r = await inRolledBack(branchOneOnly(), async (tx) => ({
      deleted: await rows(tx, sql`delete from enrolment where id = ${e.id} returning 1`),
      prices: await count(tx, sql`select count(*)::int as n from enrolment_price where enrolment_id = ${e.id}`),
    }));
    expect(r.deleted).toHaveLength(1);
    expect(r.prices).toBe(0);
  });

  it("the owner can delete a manual enrolment", async () => {
    const e = manualIn(B1);
    const r = await inRolledBack(ctx("owner"), (tx) =>
      rows(tx, sql`delete from enrolment where id = ${e.id} returning 1`),
    );
    expect(r).toHaveLength(1);
  });
});

describe("B3: consent, guardian links and guardians follow the student's branch", () => {
  /** A branch-2 student with consent rows in the seed. */
  const b2Student = () =>
    rec.students.find((s) => s.branchId === B2 && rec.consents.some((c) => c.studentId === s.id))!;
  const guardianOf = (studentId: string) => rec.studentGuardians.find((l) => l.studentId === studentId)!.guardianId;
  const guardiansSeenFrom = (branchIds: string[]) =>
    new Set(
      rec.studentGuardians
        .filter((l) => branchIds.includes(rec.students.find((s) => s.id === l.studentId)!.branchId))
        .map((l) => l.guardianId),
    );
  const consentInsert = (studentId: string, guardianId: string | null, by = user("branch_manager").id) =>
    sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
        values (${A.id}, ${studentId}, ${guardianId}, 'messages', 'withdrawn', 'staff', ${by})`;

  it("a branch-1 manager reads no consent of branch-2 students and cannot record one", async () => {
    const s = b2Student();
    const n = await withTenant(
      branchOneOnly(),
      (tx) => count(tx, sql`select count(*)::int as n from consent_record where student_id = ${s.id}`),
      app.db,
    );
    expect(n).toBe(0);
    expect(await failsIn(branchOneOnly(), consentInsert(s.id, guardianOf(s.id)))).toMatch(/row-level security/);
    // Its own students still work.
    const own = studentIn(B1);
    const ok = await inRolledBack(branchOneOnly(), (tx) => tx.execute(consentInsert(own.id, guardianOf(own.id))));
    expect(ok).toBeDefined();
  });

  it("a consent row may only name a guardian linked to the student (N5)", async () => {
    const s = studentIn(B1);
    const stranger = rec.guardians.find(
      (g) => !rec.studentGuardians.some((l) => l.studentId === s.id && l.guardianId === g.id),
    )!;
    expect(await failsIn(ctx("owner"), consentInsert(s.id, stranger.id, user("owner").id))).toMatch(
      /row-level security/,
    );
  });

  it("student_guardian: a branch-1 manager sees and writes links of its own students only", async () => {
    const s2 = studentIn(B2);
    const n = await withTenant(
      branchOneOnly(),
      (tx) => count(tx, sql`select count(*)::int as n from student_guardian where student_id = ${s2.id}`),
      app.db,
    );
    expect(n).toBe(0);
    expect(
      await failsIn(
        branchOneOnly(),
        sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
            values (${A.id}, ${s2.id}, ${guardianOf(studentIn(B1).id)}, 'other')`,
      ),
    ).toMatch(/row-level security/);
  });

  for (const role of ["branch_manager", "sales"] as const) {
    it(`${role} sees only the guardians of students in its branches`, async () => {
      const c = ctx(role);
      const seen = await withTenant(
        c,
        (tx) => rows<{ id: string }>(tx, sql`select id from guardian order by id`),
        app.db,
      );
      const expected = [...guardiansSeenFrom(c.branchIds)].sort();
      expect(seen.map((g) => g.id)).toEqual(expected);
      expect(expected.length).toBeLessThan(rec.guardians.length);
    });
  }

  it("a guardian of another branch is found only by exact phone, and becomes visible once linked", async () => {
    const hidden = rec.guardians.find((g) => !guardiansSeenFrom([B1]).has(g.id))!;
    const own = studentIn(B1);
    const r = await inRolledBack(branchOneOnly(), async (tx) => ({
      byPhone: await rows(tx, sql`select id from guardian where phone = ${hidden.phone}`),
      lookup: await rows<{ id: string }>(tx, sql`select id from app_find_guardian_by_phone(${hidden.phone})`),
      partial: await rows(tx, sql`select id from app_find_guardian_by_phone(${hidden.phone.slice(0, 6)})`),
      afterLink: await (async () => {
        await tx.execute(
          sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
              values (${A.id}, ${own.id}, ${hidden.id}, 'other')`,
        );
        return rows(tx, sql`select id from guardian where id = ${hidden.id}`);
      })(),
    }));
    expect(r.byPhone).toHaveLength(0);
    expect(r.lookup).toEqual([{ id: hidden.id }]);
    expect(r.partial).toHaveLength(0);
    expect(r.afterLink).toHaveLength(1);
    for (const c of [ctx("teacher"), preSignIn()]) {
      const none = await withTenant(
        c,
        (tx) => rows(tx, sql`select id from app_find_guardian_by_phone(${hidden.phone})`),
        app.db,
      );
      expect(none).toHaveLength(0);
    }
  });

  it("a new guardian is visible to its creator before the first link (insert ... returning)", async () => {
    const own = studentIn(B1);
    const r = await inRolledBack(branchOneOnly(), async (tx) => {
      const [g] = await rows<{ id: string }>(
        tx,
        sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh thử (Mẫu)', '0100999990') returning id`,
      );
      await tx.execute(
        sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
            values (${A.id}, ${own.id}, ${g.id}, 'mother')`,
      );
      return rows(tx, sql`select id from guardian where id = ${g.id}`);
    });
    expect(r).toHaveLength(1);
  });

  it("a branch-1 manager cannot edit or delete a guardian of branch-2 students", async () => {
    const hidden = rec.guardians.find((g) => !guardiansSeenFrom([B1]).has(g.id))!;
    const touched = await inRolledBack(branchOneOnly(), async (tx) => {
      const u = await rows(tx, sql`update guardian set full_name = 'x' where id = ${hidden.id} returning 1`);
      const d = await rows(tx, sql`delete from guardian where id = ${hidden.id} returning 1`);
      return u.length + d.length;
    });
    expect(touched).toBe(0);
  });
});

describe("B4: sign-in tables", () => {
  const pa = rec.portalAccount;
  const insertSession = (userId: string | null, portalAccountId: string | null = null) =>
    sql`insert into session (token_hash, tenant_id, user_id, portal_account_id, auth_method, idle_expires_at, expires_at)
        values (md5(random()::text), ${A.id}, ${userId}, ${portalAccountId}, ${userId ? "password" : "otp_sms"},
                now() + interval '1 day', now() + interval '30 days')`;

  it("a signed-in teacher cannot create a session for another user or a portal account", async () => {
    expect(await failsIn(ctx("teacher"), insertSession(user("owner").id))).toMatch(/row-level security/);
    expect(await failsIn(ctx("teacher"), insertSession(null, pa.id))).toMatch(/row-level security/);
    const own = await inRolledBack(ctx("teacher"), (tx) => tx.execute(insertSession(user("teacher").id)));
    expect(own).toBeDefined();
  });

  it("the owner cannot create a session for another user either", async () => {
    expect(await failsIn(ctx("owner"), insertSession(user("teacher").id))).toMatch(/row-level security/);
  });

  it("staff read only their own sessions; the owner reads and ends other staff sessions", async () => {
    const r = await withTenant(
      ctx("teacher"),
      async (tx) => ({
        all: await count(tx, sql`select count(*)::int as n from session`),
        updated: (await rows(tx, sql`update session set last_seen_at = now() returning 1`)).length,
        deleted: (await rows(tx, sql`delete from session returning 1`)).length,
      }),
      app.db,
    );
    expect(r).toEqual({ all: 0, updated: 0, deleted: 0 });
    const owner = await withTenant(
      ctx("owner"),
      async (tx) => ({
        staff: await count(tx, sql`select count(*)::int as n from session where user_id is not null`),
        portal: await count(tx, sql`select count(*)::int as n from session where portal_account_id is not null`),
      }),
      app.db,
    );
    expect(owner.staff).toBeGreaterThan(0);
    expect(owner.portal).toBe(0);
    // Ending a teacher's sessions (account disabled): insert one before sign-in, end it as the owner.
    const ended = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`select set_config('app.user_id', '', true), set_config('app.role', '', true)`);
      await tx.execute(insertSession(user("teacher").id));
      await tx.execute(
        sql`select set_config('app.user_id', ${user("owner").id}, true), set_config('app.role', 'owner', true)`,
      );
      return rows(tx, sql`delete from session where user_id = ${user("teacher").id} returning 1`);
    });
    expect(ended).toHaveLength(1);
  });

  it("one_time_code is closed to every signed-in context, the owner included", async () => {
    for (const role of ["owner", "branch_manager", "teacher"] as const) {
      const c = allBranches(role);
      expect(await withTenant(c, (tx) => count(tx, sql`select count(*)::int as n from one_time_code`), app.db)).toBe(0);
      expect(
        await failsIn(
          c,
          sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
              values (${A.id}, ${pa.phone}, 'h', 'sms', now() + interval '5 minutes')`,
        ),
      ).toMatch(/row-level security/);
    }
    const before = await withTenant(preSignIn(), (tx) => count(tx, sql`select count(*)::int as n from one_time_code`), app.db);
    expect(before).toBeGreaterThan(0);
  });

  it("before sign-in, portal accounts are read and their sign-in recorded, nothing else", async () => {
    const recorded = await inRolledBack(preSignIn(), (tx) =>
      rows(tx, sql`update portal_account set last_sign_in_at = now() where id = ${pa.id} returning 1`),
    );
    expect(recorded).toHaveLength(1);
    for (const q of [
      sql`update portal_account set phone = '0100999991' where id = ${pa.id}`,
      sql`update portal_account set status = 'disabled' where id = ${pa.id}`,
    ]) {
      expect(await failsIn(preSignIn(), q)).toMatch(/only the last sign-in time/);
    }
    expect(
      await failsIn(
        preSignIn(),
        sql`insert into portal_account (tenant_id, kind, guardian_id, phone)
            values (${A.id}, 'guardian', ${rec.guardians[1].id}, '0100999992')`,
      ),
    ).toMatch(/row-level security/);
    expect(
      await failsIn(
        preSignIn(),
        sql`insert into portal_account_student (tenant_id, portal_account_id, student_id)
            values (${A.id}, ${pa.id}, ${studentIn(B2).id})`,
      ),
    ).toMatch(/row-level security/);
    const removed = await inRolledBack(preSignIn(), async (tx) => {
      const a = await rows(tx, sql`delete from portal_account_student returning 1`);
      const b = await rows(tx, sql`delete from portal_account returning 1`);
      return a.length + b.length;
    });
    expect(removed).toBe(0);
  });

  it("staff see portal accounts and links only for students and guardians they can see", async () => {
    const visibleGuardians = (branchIds: string[]) =>
      rec.studentGuardians
        .filter((l) => branchIds.includes(rec.students.find((s) => s.id === l.studentId)!.branchId))
        .map((l) => l.guardianId);
    for (const c of [branchOneOnly(), ctx("sales")]) {
      const r = await withTenant(
        c,
        async (tx) => ({
          accounts: await count(tx, sql`select count(*)::int as n from portal_account`),
          links: await rows<{ student_id: string }>(tx, sql`select student_id from portal_account_student`),
        }),
        app.db,
      );
      expect(r.accounts, c.role!).toBe(visibleGuardians(c.branchIds).includes(pa.guardianId) ? 1 : 0);
      const visibleStudents = pa.studentIds.filter((id) =>
        c.branchIds.includes(rec.students.find((s) => s.id === id)!.branchId),
      );
      expect(r.links.map((l) => l.student_id).sort(), c.role!).toEqual(visibleStudents.sort());
    }
  });
});

describe("N2, N3: rows stay with their job's and their student's branch", () => {
  it("an import row cannot sit under another branch's job", async () => {
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data)
            values (${A.id}, ${B2}, ${job.id}, 998, '{}'::jsonb)`,
      ),
    ).toMatch(/import_row_job_fk/);
  });

  it("an enrolment is made at the student's own branch", async () => {
    const s = studentIn(B1);
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B2}, ${s.id}, ${multiBranchCourse().id}, '2026-12-01')`,
      ),
    ).toMatch(/an enrolment must be at the student's branch/);
  });

  it("a branch-1 manager cannot enrol a branch-2 student into branch 1", async () => {
    expect(
      await failsIn(
        branchOneOnly(),
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${studentIn(B2).id}, ${multiBranchCourse().id}, '2026-12-01')`,
      ),
    ).toMatch(/an enrolment must be at the student's branch/);
  });
});
