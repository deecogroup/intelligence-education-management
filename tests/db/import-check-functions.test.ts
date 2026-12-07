// Import check functions (issue #27, drizzle/0011_import_check_functions.sql): cross-branch
// duplicate/sibling matching by guardian phone and the student code clash check. Runs as the
// APP role against the seed (scripts/db/seed-data.mts): tenant A, branch 1 has the even
// students, branch 2 the odd ones; the seed sales user works at branch 2 only.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);

function ctx(role: StaffRole, t = A): RequestContext {
  const u = t.users.find((x) => x.role === role)!;
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
  };
}

type Match = {
  guardian_id: string;
  guardian_phone: string;
  student_id: string | null;
  student_branch_id: string | null;
  student_full_name: string | null;
  student_code: string | null;
};

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

/** text[] parameter as one bind value (drizzle would expand a JS array into a list). */
const textArray = (xs: string[]) => sql`${JSON.stringify(xs)}::jsonb`;
const asArray = (xs: string[]) =>
  sql`(select coalesce(array_agg(v), '{}'::text[]) from jsonb_array_elements_text(${textArray(xs)}) v)`;

const match = (tx: Db | Tx, phones: string[]) =>
  tx.execute(sql`select * from app_import_match_students(${asArray(phones)})`) as unknown as Promise<Match[]>;
const codesTaken = async (tx: Db | Tx, codes: string[]) =>
  ((await tx.execute(sql`select t as code from app_student_codes_taken(${asArray(codes)}) t`)) as unknown as {
    code: string;
  }[]).map((r) => r.code);

async function pgError(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; code?: string; cause?: { message?: string; code?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}

const rec = A.records;
const guardianOf = (studentId: string) =>
  rec.guardians.find((g) => g.id === rec.studentGuardians.find((l) => l.studentId === studentId)!.guardianId)!;
const branchOneStudent = rec.students.find((s) => s.branchId === B1)!;
const branchOnePhone = guardianOf(branchOneStudent.id).phone;
const studentsOfPhone = (phone: string) =>
  rec.studentGuardians
    .filter((l) => l.guardianId === rec.guardians.find((g) => g.phone === phone)!.id)
    .map((l) => l.studentId)
    .sort();
const aPhones = new Set(rec.guardians.map((g) => g.phone));
const bOnlyPhones = B.records.guardians.map((g) => g.phone).filter((p) => !aPhones.has(p));
const aCodes = new Set(rec.students.map((s) => s.studentCode));
const bOnlyCodes = B.records.students.map((s) => s.studentCode).filter((c) => !aCodes.has(c));

describe("app_import_match_students", () => {
  it("lets a branch-2 sales user match a branch-1 student, without widening its own context", async () => {
    const sales = ctx("sales");
    expect(sales.branchIds).toEqual([B2]);
    await withTenant(
      sales,
      async (tx) => {
        // Not visible directly: student is branch-scoped.
        const direct = (await tx.execute(
          sql`select count(*)::int as n from student where id = ${branchOneStudent.id}`,
        )) as unknown as { n: number }[];
        expect(direct[0].n).toBe(0);

        const rows = await match(tx, [branchOnePhone]);
        expect(rows.map((r) => r.student_id).sort()).toEqual(studentsOfPhone(branchOnePhone));
        const row = rows.find((r) => r.student_id === branchOneStudent.id)!;
        expect(row).toEqual({
          guardian_id: guardianOf(branchOneStudent.id).id,
          guardian_phone: branchOnePhone,
          student_id: branchOneStudent.id,
          student_branch_id: B1,
          student_full_name: branchOneStudent.fullName,
          student_code: branchOneStudent.studentCode,
        });

        // The caller's branch list is restored and still applies after the call.
        const after = (await tx.execute(sql`select app_current_branch_ids()::text[] as b,
            (select count(*)::int from student where id = ${branchOneStudent.id}) as n`)) as unknown as {
          b: string[];
          n: number;
        }[];
        expect(after[0]).toEqual({ b: [B2], n: 0 });
      },
      app.db,
    );
  });

  it("returns every seed guardian phone of the tenant for the owner, and unknown phones match nothing", async () => {
    const phones = [...aPhones, "0999999999", "not a phone"];
    const rows = await withTenant(ctx("owner"), (tx) => match(tx, phones), app.db);
    expect(new Set(rows.map((r) => r.guardian_phone))).toEqual(aPhones);
    expect(rows.map((r) => r.student_id).sort()).toEqual(rec.students.map((s) => s.id).sort());
  });

  it("never matches another tenant's guardians", async () => {
    expect(bOnlyPhones.length).toBeGreaterThan(0);
    for (const role of ["owner", "branch_manager", "sales"] as const) {
      expect(await withTenant(ctx(role), (tx) => match(tx, bOnlyPhones), app.db), role).toEqual([]);
    }
    // And tenant B sees its own.
    const own = await withTenant(ctx("sales", B), (tx) => match(tx, bOnlyPhones), app.db);
    expect(own.length).toBeGreaterThan(0);
  });

  it("refuses accountant, HR, teacher and contexts without a role (42501)", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      const err = await pgError(withTenant(ctx(role), (tx) => match(tx, [branchOnePhone]), app.db));
      expect(err.code, role).toBe("42501");
    }
    const preSignIn: RequestContext = { tenantId: A.id, actorType: "anonymous", userId: null, role: null, branchIds: [] };
    expect((await pgError(withTenant(preSignIn, (tx) => match(tx, [branchOnePhone]), app.db))).code).toBe("42501");
  });

  it("returns no rows without tenant context", async () => {
    expect(await match(app.db, [branchOnePhone])).toEqual([]);
  });

  it("accepts 1000 phones and refuses 1001 (54000)", async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `09${String(i).padStart(8, "0")}`);
    await withTenant(ctx("sales"), (tx) => match(tx, many(1000)), app.db);
    const err = await pgError(withTenant(ctx("sales"), (tx) => match(tx, many(1001)), app.db));
    expect(err.code).toBe("54000");
  });
});

describe("app_student_codes_taken", () => {
  const branchOneCode = branchOneStudent.studentCode;

  it("reports a code used at another branch to a branch-2 sales user, once", async () => {
    const taken = await withTenant(
      ctx("sales"),
      (tx) => codesTaken(tx, [branchOneCode, branchOneCode, "HV-FREE-0001", " " + branchOneCode]),
      app.db,
    );
    expect(taken).toEqual([branchOneCode]);
  });

  it("never reports another tenant's codes", async () => {
    expect(bOnlyCodes.length).toBeGreaterThan(0);
    expect(await withTenant(ctx("owner"), (tx) => codesTaken(tx, bOnlyCodes), app.db)).toEqual([]);
  });

  it("refuses accountant, HR, teacher (42501); no rows without tenant context", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      const err = await pgError(withTenant(ctx(role), (tx) => codesTaken(tx, [branchOneCode]), app.db));
      expect(err.code, role).toBe("42501");
    }
    expect(await codesTaken(app.db, [branchOneCode])).toEqual([]);
  });

  it("refuses more than 1000 codes (54000)", async () => {
    const codes = Array.from({ length: 1001 }, (_, i) => `X${i}`);
    const err = await pgError(withTenant(ctx("branch_manager"), (tx) => codesTaken(tx, codes), app.db));
    expect(err.code).toBe("54000");
  });
});

describe("grants", () => {
  it("only iem_app (and the owner) may execute the functions", async () => {
    const rows = (await app.db.execute(sql`
      select p.proname, p.prosecdef, has_function_privilege('public', p.oid, 'execute') as pub,
             has_function_privilege('iem_app', p.oid, 'execute') as app, p.proconfig
        from pg_proc p
       where p.proname in ('app_import_match_students', 'app_student_codes_taken')
       order by p.proname`)) as unknown as {
      proname: string;
      prosecdef: boolean;
      pub: boolean;
      app: boolean;
      proconfig: string[];
    }[];
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.prosecdef, r.proname).toBe(true);
      expect(r.pub, r.proname).toBe(false);
      expect(r.app, r.proname).toBe(true);
      expect(r.proconfig.some((c) => c.startsWith("search_path=")), r.proname).toBe(true);
    }
  });
});
