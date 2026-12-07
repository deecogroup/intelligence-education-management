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
  "import_job",
  "import_mapping",
  "import_row",
  "portal_account",
  "portal_account_student",
  "one_time_code",
  "session",
];

describe("schema v2 part 1 tables", () => {
  it("exist with tenant_id and grants for the app role (consent_record append-only)", async () => {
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
      expect(privs[t], t).toBe(t === "consent_record" ? "INSERT,SELECT" : "DELETE,INSERT,SELECT,UPDATE");
    }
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
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, agreed_price_vnd)
          values (${A.id}, ${b}, ${s1().id}, ${rec.courses[0].id}, '2026-12-01', 1000000)`,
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
      ).toMatch(/row-level security/);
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

describe("restricted money columns (criterion 8)", () => {
  for (const role of ["teacher", "hr"] as const) {
    it(`${role} cannot read course fees or agreed prices, directly or through slice A`, async () => {
      const c = ctx(role, { branchIds: A.branches.map((b) => b.id) });
      await withTenant(
        c,
        async (tx) => {
          expect(await count(tx, sql`select count(*)::int as n from course_fee`)).toBe(0);
          expect(await count(tx, sql`select count(*)::int as n from enrolment`)).toBe(0);
          expect(await contextCanSeeTuition(tx)).toBe(false);
          const courses = await listCourses(tx);
          expect(courses).toHaveLength(rec.courses.length);
          expect(courses.every((x) => x.feeVnd === null)).toBe(true);
          expect(await listStudentEnrolments(tx, enrolmentIn(B1).studentId)).toEqual([]);
        },
        app.db,
      );
    });
  }

  it("a context without a staff role (pre-sign-in, system job) sees no fees or enrolments", async () => {
    const r = await withTenant(
      { ...preSignIn(), branchIds: A.branches.map((b) => b.id) },
      async (tx) => ({
        fees: await count(tx, sql`select count(*)::int as n from course_fee`),
        enrolments: await count(tx, sql`select count(*)::int as n from enrolment`),
      }),
      app.db,
    );
    expect(r).toEqual({ fees: 0, enrolments: 0 });
  });

  for (const role of ["owner", "branch_manager", "accountant", "sales"] as const) {
    it(`${role} reads fees and the agreed prices of its branches`, async () => {
      const c = ctx(role);
      await withTenant(
        c,
        async (tx) => {
          const courses = await listCourses(tx);
          expect(courses.map((x) => x.feeVnd).sort()).toEqual(rec.courses.map((x) => x.feeVnd).sort());
          const visible = rec.enrolments.filter((e) => c.branchIds.includes(e.branchId));
          expect(await count(tx, sql`select count(*)::int as n from enrolment`)).toBe(visible.length);
          const e = visible[0];
          const list = await listStudentEnrolments(tx, e.studentId);
          expect(list.find((x) => x.id === e.id)?.agreedPriceVnd).toBe(e.agreedPriceVnd);
        },
        app.db,
      );
    });
  }

  it("sales limited to branch 2 does not see branch-1 agreed prices", async () => {
    const e = enrolmentIn(B1);
    const list = await withTenant(ctx("sales"), (tx) => listStudentEnrolments(tx, e.studentId), app.db);
    expect(list).toEqual([]);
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
      const message = await pgError(
        inRolledBack(ctx(role), async (tx) => {
          const [c] = await rows<{ id: string }>(
            tx,
            sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
                values (${A.id}, 'Khóa thử (Mẫu)', 'sessions', 10, 60) returning id`,
          );
          await tx.execute(sql`insert into course_fee (tenant_id, course_id, fee_vnd) values (${A.id}, ${c.id}, 1000000)`);
        }),
      );
      expect(message, role).toMatch(/row-level security/);
    }
    const updated = await inRolledBack(ctx("owner"), (tx) =>
      rows(tx, sql`update course_fee set fee_vnd = fee_vnd + 100000 where course_id = ${courseId} returning 1`),
    );
    expect(updated).toHaveLength(1);
  });

  it("changing a fee leaves existing enrolments' agreed prices untouched", async () => {
    const e = rec.enrolments.find((x) => x.courseId === rec.courses[0].id)!;
    const price = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update course_fee set fee_vnd = fee_vnd * 2 where course_id = ${e.courseId}`);
      return rows<{ p: number }>(tx, sql`select agreed_price_vnd::int as p from enrolment where id = ${e.id}`);
    });
    expect(price).toEqual([{ p: e.agreedPriceVnd }]);
  });
});

describe("agreed price: only the owner may change it (defaults row 21)", () => {
  const e = () => enrolmentIn(B1);

  for (const role of ["branch_manager", "accountant", "sales"] as const) {
    it(`${role} cannot change an agreed price`, async () => {
      const c = ctx(role, { branchIds: A.branches.map((b) => b.id) });
      const message = await failsIn(
        c,
        sql`update enrolment set agreed_price_vnd = agreed_price_vnd - 1 where id = ${e().id}`,
      );
      expect(message).toMatch(/only the owner may change an enrolment agreed price/);
    });
  }

  it("a branch manager can still update other enrolment fields", async () => {
    const r = await inRolledBack(branchOneOnly(), (tx) =>
      rows(tx, sql`update enrolment set status = 'finished', updated_at = now() where id = ${e().id} returning 1`),
    );
    expect(r).toHaveLength(1);
  });

  it("the owner can change it", async () => {
    const r = await inRolledBack(ctx("owner"), (tx) =>
      rows<{ p: number }>(
        tx,
        sql`update enrolment set agreed_price_vnd = 1234000 where id = ${e().id} returning agreed_price_vnd::int as p`,
      ),
    );
    expect(r).toEqual([{ p: 1234000 }]);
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
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, agreed_price_vnd)
          values (${A.id}, ${B1}, ${studentId}, ${courseId}, '2026-12-01', 1000000)`;
    expect(await failsIn(ctx("owner"), insert(bStudent.id, rec.courses[0].id))).toMatch(/foreign key/);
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
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, agreed_price_vnd, source, import_job_id)
            values (${A.id}, ${B1}, ${studentIn(B1).id}, ${rec.courses[0].id}, '2026-12-01', 1000000, 'manual', ${job.id})`,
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
