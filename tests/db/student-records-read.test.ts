// Student list and profile reads (issue #32) against the seeded database, as the APP role with
// RLS: search (accent-insensitive names, codes, parent phones in any written form), filters,
// paging, branch and tenant isolation, and the price field rule (AC5).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getStudentProfile, listStudents, type StudentListFilter } from "@/modules/records/students";
import { decodeStudentCursor } from "@/modules/records/student-list-params";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type T = typeof A;
const [B1, B2] = A.branches.map((b) => b.id);
const userOf = (t: T, role: StaffRole) => t.users.find((u) => u.role === role)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

const ctx = (t: T, role: StaffRole, branchIds = t.branches.map((b) => b.id)): RequestContext => ({
  tenantId: t.id,
  userId: userOf(t, role).id,
  role,
  branchIds,
});

const filter = (f: Partial<StudentListFilter> = {}): StudentListFilter => ({
  branchIds: [B1, B2],
  q: null,
  status: null,
  courseId: null,
  cursor: null,
  ...f,
});

const list = (c: RequestContext, f: Partial<StudentListFilter> = {}) =>
  withTenant(c, (tx) => listStudents(tx, filter({ branchIds: c.branchIds, ...f })), app.db);

/** A string with its Vietnamese marks removed and in upper case, e.g. "Nguyễn" -> "NGUYEN". */
const plainUpper = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D").toUpperCase();

describe("listStudents", () => {
  it("lists the owner's students of both branches, sorted by name", async () => {
    const page = await list(ctx(A, "owner"));
    const seedIds = A.records.students.map((s) => s.id).sort();
    expect(page.items.map((s) => s.id).sort()).toEqual(seedIds);
    // The database's own order of the sort key (collation-dependent, so not compared in JS).
    const ordered = (await withTenant(
      ctx(A, "owner"),
      (tx) => tx.execute(sql`select id from student order by lower(full_name), id`),
      app.db,
    )) as unknown as { id: string }[];
    expect(page.items.map((s) => s.id)).toEqual(ordered.map((r) => r.id));
    expect(page.nextCursor).toBeNull();
    // Parent phone of the primary contact.
    const first = A.records.students[0];
    const g = A.records.guardians.find((x) => x.id === A.records.studentGuardians.find((l) => l.studentId === first.id)!.guardianId)!;
    expect(page.items.find((s) => s.id === first.id)!.parentPhone).toBe(g.phone);
  });

  it("shows a branch manager only branch 1, even when asked for branch 2", async () => {
    const bm = ctx(A, "branch_manager", [B1]);
    const page = await list(bm, { branchIds: [B1, B2] });
    expect(page.items.length).toBeGreaterThan(0);
    expect(new Set(page.items.map((s) => s.branchId))).toEqual(new Set([B1]));
  });

  it("finds a name without accents, in any case, and partially", async () => {
    const target = A.records.students[1];
    const words = target.fullName.split(" ");
    const term = plainUpper(words.slice(-3, -1).join(" ")); // e.g. "VAN AN" (before the fake mark)
    const page = await list(ctx(A, "owner"), { q: term });
    expect(page.items.map((s) => s.id)).toContain(target.id);
    for (const s of page.items) expect(plainUpper(s.fullName)).toContain(term);
  });

  it("finds by student code, partially and in lower case", async () => {
    const target = A.records.students[3];
    const page = await list(ctx(A, "owner"), { q: target.studentCode.slice(-5).toLowerCase() });
    expect(page.items.map((s) => s.id)).toEqual([target.id]);
  });

  it("finds by any written form of a linked parent phone", async () => {
    const link = A.records.studentGuardians[2];
    const phone = A.records.guardians.find((g) => g.id === link.guardianId)!.phone; // 0100xxxxxx
    const expected = A.records.studentGuardians.filter((l) => l.guardianId === link.guardianId).map((l) => l.studentId).sort();
    for (const term of [
      phone,
      `${phone.slice(0, 4)}.${phone.slice(4, 7)}.${phone.slice(7)}`,
      `+84 ${phone.slice(1, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`,
      phone.slice(-6),
    ]) {
      const page = await list(ctx(A, "owner"), { q: term });
      expect(page.items.map((s) => s.id).sort(), term).toEqual(expected);
    }
  });

  it("treats LIKE wildcards in the term literally", async () => {
    expect((await list(ctx(A, "owner"), { q: "%%" })).items).toEqual([]);
    expect((await list(ctx(A, "owner"), { q: "__" })).items).toEqual([]);
  });

  it("filters by status and course", async () => {
    const leads = await list(ctx(A, "owner"), { status: "lead" });
    expect(leads.items.length).toBeGreaterThan(0);
    expect(leads.items.every((s) => s.status === "lead")).toBe(true);

    const course = A.records.courses[1];
    const enrolled = new Set(A.records.enrolments.filter((e) => e.courseId === course.id).map((e) => e.studentId));
    const page = await list(ctx(A, "owner"), { courseId: course.id });
    expect(new Set(page.items.map((s) => s.id))).toEqual(enrolled);
  });

  it("pages with an opaque cursor, without repeats or gaps", async () => {
    // One REPEATABLE READ transaction, so rows other test files commit meanwhile (imports, class
    // rosters, leads) cannot appear between the full list, the raw ordering and the paged read.
    const c = ctx(A, "owner");
    const { all, rows, rest } = await app.db.transaction(
      async (tx) => {
        await setRequestContext(tx, c);
        const all = (await listStudents(tx, filter({ branchIds: c.branchIds }))).items.map((s) => s.id);
        const rows = (await tx.execute(
          sql`select lower(full_name) as name, id from student order by lower(full_name), id`,
        )) as unknown as { name: string; id: string }[];
        // Page through with a cursor built from the 5th row: the rest must follow in order.
        const cursor = { name: rows[4].name, id: rows[4].id };
        const rest = await listStudents(tx, filter({ branchIds: c.branchIds, cursor }));
        return { all, rows, rest };
      },
      { isolationLevel: "repeatable read" },
    );
    expect(rows.slice(0, all.length).map((r) => r.id)).toEqual(all);
    expect(rest.items.map((s) => s.id)).toEqual(all.slice(5));
    expect(decodeStudentCursor("garbage")).toBeNull();
  });

  it("returns nothing for another tenant's context asking for this tenant's branches", async () => {
    const page = await list({ ...ctx(B, "owner"), branchIds: [B1, B2] });
    expect(page.items).toEqual([]);
  });
});

describe("getStudentProfile", () => {
  const studentOf = (branchId: string) => A.records.students.find((s) => s.branchId === branchId && s.status === "enrolled")!;
  const profile = (c: RequestContext, id: string, tuition = true) =>
    withTenant(c, (tx) => getStudentProfile(tx, id, () => tuition), app.db);

  it("returns details, guardians, enrolments with price and consent per scope", async () => {
    const s = A.records.students[0];
    const p = (await profile(ctx(A, "owner"), s.id))!;
    expect(p.fullName).toBe(s.fullName);
    expect(p.guardians).toHaveLength(1);
    expect(p.guardians[0].isPrimary).toBe(true);
    expect(p.enrolments.length).toBeGreaterThan(0);
    expect(p.enrolments[0]).toHaveProperty("agreedPriceVnd");
    expect(typeof p.enrolments[0].agreedPriceVnd).toBe("number");
    expect(p.consent.map((c) => [c.scope, c.decision])).toEqual([
      ["messages", "granted"],
      ["portal", null],
      ["data_use", "granted"],
    ]);
  });

  it("shows who decided, the source and the staff note per scope to the roles that read consent (#175)", async () => {
    const s = studentOf(B1);
    const g = A.records.studentGuardians.find((l) => l.studentId === s.id)!.guardianId;
    class Rollback extends Error {}
    const seen: Record<string, Awaited<ReturnType<typeof getStudentProfile>>> = {};
    await withTenant(
      ctx(A, "owner"),
      async (tx) => {
        await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id, occurred_at, note)
          values (${A.id}, ${s.id}, ${g}, 'messages', 'withdrawn', 'staff', ${userOf(A, "owner").id}, now(), 'Ghi chú mẫu (FAKE)')`);
        await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_portal_account_id, occurred_at)
          values (${A.id}, ${s.id}, ${g}, 'portal', 'granted', 'portal', ${A.records.portalAccount.id}, now())`);
        for (const [role, branches] of [["owner", [B1, B2]], ["branch_manager", [B1]], ["accountant", [B1, B2]], ["teacher", [B1]], ["hr", [B1]]] as const) {
          await setRequestContext(tx, ctx(A, role, [...branches]));
          seen[role] = await getStudentProfile(tx, s.id, () => false);
        }
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    for (const role of ["owner", "branch_manager", "accountant"]) {
      const c = seen[role]!.consent;
      expect(c.find((x) => x.scope === "messages")).toMatchObject({ decision: "withdrawn", source: "staff", decidedBy: "staff", note: "Ghi chú mẫu (FAKE)" });
      expect(c.find((x) => x.scope === "portal")).toMatchObject({ decision: "granted", source: "portal", decidedBy: "parent", note: null });
    }
    expect(seen.teacher).toBeNull();
    expect(seen.hr).toBeNull();
  });

  it("lists siblings linked through the same parent", async () => {
    const byGuardian = new Map<string, string[]>();
    for (const l of A.records.studentGuardians) byGuardian.set(l.guardianId, [...(byGuardian.get(l.guardianId) ?? []), l.studentId]);
    const family = [...byGuardian.values()].find((ids) => ids.length > 1);
    expect(family, "the seed links one parent to children in both branches").toBeDefined();
    const p = (await profile(ctx(A, "owner"), family![0]))!;
    expect(p.siblings.map((s) => s.id).sort()).toEqual(family!.slice(1).sort());
  });

  it("hides a sibling at a branch the user does not have", async () => {
    const byGuardian = new Map<string, string[]>();
    for (const l of A.records.studentGuardians) byGuardian.set(l.guardianId, [...(byGuardian.get(l.guardianId) ?? []), l.studentId]);
    const branchOf = (id: string) => A.records.students.find((s) => s.id === id)!.branchId;
    const family = [...byGuardian.values()].find((ids) => ids.some((id) => branchOf(id) === B1) && ids.some((id) => branchOf(id) === B2));
    expect(family, "the seed has a family across both branches").toBeDefined();
    const inB1 = family!.filter((id) => branchOf(id) === B1);
    const p = (await profile(ctx(A, "branch_manager", [B1]), inB1[0]))!;
    for (const s of p.siblings) expect(branchOf(s.id)).toBe(B1);
    expect(p.siblings.map((s) => s.id).sort()).toEqual(inB1.slice(1).sort());
  });

  it("omits the price field when the caller may not see tuition (AC5)", async () => {
    const p = (await profile(ctx(A, "owner"), A.records.students[0].id, false))!;
    for (const e of p.enrolments) expect(e).not.toHaveProperty("agreedPriceVnd");
  });

  it("is null for a student of a branch the user does not have, and of another tenant (AC6)", async () => {
    expect(await profile(ctx(A, "branch_manager", [B1]), studentOf(B2).id)).toBeNull();
    expect(await profile(ctx(A, "branch_manager", [B1]), studentOf(B1).id)).not.toBeNull();
    expect(await profile(ctx(B, "owner"), studentOf(B1).id)).toBeNull();
  });

  it("is null for HR and teachers: the database hides student records from them", async () => {
    expect(await profile(ctx(A, "hr"), studentOf(B1).id)).toBeNull();
    expect(await profile(ctx(A, "teacher"), studentOf(B1).id)).toBeNull();
  });
});
