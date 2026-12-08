// Course catalogue service (issue #29) as the APP role under row-level security: who adds and
// edits courses (defaults row 30), who sees list prices (row 36), fee changes audited with old
// and new value (AC2), retiring, stale edits and duplicate names. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createCourse, listCourses, updateCourse } from "@/features/courses/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const multiBranch = A.records.courses.find((c) => c.branchIds.length === 2)!;
const onlyB2 = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B2)!;

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? [B1, B2] : u.branchIds };
}

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const audits = (tx: Tx, id: string) =>
  tx.execute(sql`select action, data from audit_log where entity_type = 'course' and entity_id = ${id} order by occurred_at, action`) as unknown as Promise<
    { action: string; data: Record<string, unknown> }[]
  >;

const base = { name: "Khóa Mẫu Kiểm Thử", level: "A1", billingUnit: "sessions", length: 24, sessionMinutes: 90 };

describe("course catalogue service", () => {
  it("owner adds a course at two branches with one fee, then changes the fee (audited old and new)", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      const created = await createCourse({ tx }, owner, { ...base, branchIds: [B1, B2], feeVnd: "4.500.000" });
      if (!created.ok) throw new Error(JSON.stringify(created));
      const id = created.data.id;
      const fees1 = await tx.execute(sql`select branch_id, fee_vnd from course_fee where course_id = ${id} order by branch_id`);
      const listed = (await listCourses(tx, owner)).find((c) => c.id === id)!;
      const changed = await updateCourse({ tx }, owner, { ...base, id, version: listed.version, status: "active", branchIds: [B1, B2], feeVnd: "5,000,000 đ" });
      const fees2 = await tx.execute(sql`select fee_vnd::int as fee_vnd from course_fee where course_id = ${id}`);
      return { listed, changed, fees1, fees2, audits: await audits(tx, id) };
    });
    expect(seen.listed).toMatchObject({ feeVnd: 4_500_000, branchIds: expect.arrayContaining([B1, B2]), canEdit: true, length: 24 });
    expect(seen.fees1).toHaveLength(2);
    expect(seen.changed).toMatchObject({ ok: true });
    expect(seen.fees2).toEqual([{ fee_vnd: 5_000_000 }, { fee_vnd: 5_000_000 }]);
    expect(seen.audits.map((a) => [a.action, a.data])).toEqual([
      ["course.created", expect.objectContaining({ branchCount: 2 })],
      ["course.fee_changed", expect.objectContaining({ oldFeeVnd: null, newFeeVnd: 4_500_000 })],
      ["course.fee_changed", expect.objectContaining({ oldFeeVnd: 4_500_000, newFeeVnd: 5_000_000 })],
    ]);
  });

  it("a branch manager adds and edits a course at their branch, without a fee", async () => {
    const bm = ctx("branch_manager");
    const seen = await rolledBack(bm, async (tx) => {
      await expect(createCourse({ tx }, bm, { ...base, branchIds: [B1], feeVnd: "1000000" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(createCourse({ tx }, bm, { ...base, branchIds: [B1, B2] })).rejects.toBeInstanceOf(ForbiddenError);
      const created = await createCourse({ tx }, bm, { ...base, branchIds: [B1] });
      if (!created.ok) throw new Error(JSON.stringify(created));
      const id = created.data.id;
      const mine = (await listCourses(tx, bm)).find((c) => c.id === id)!;
      const edited = await updateCourse({ tx }, bm, { ...base, id, version: mine.version, name: "Khóa Mẫu Đã Sửa", status: "retired", branchIds: [B1] });
      const after = (await listCourses(tx, bm)).find((c) => c.id === id)!;
      // Another branch's course and a course at two branches stay the owner's.
      const shared = (await listCourses(tx, bm)).find((c) => c.id === multiBranch.id)!;
      let refused: unknown = null;
      try {
        await updateCourse({ tx }, bm, { ...base, id: shared.id, version: shared.version, status: "active", branchIds: shared.branchIds });
      } catch (e) {
        refused = e;
      }
      return { mine, edited, after, shared, refused, audits: await audits(tx, id) };
    });
    expect(seen.mine).toMatchObject({ canEdit: true, feeVnd: null });
    expect(seen.edited).toMatchObject({ ok: true });
    expect(seen.after).toMatchObject({ name: "Khóa Mẫu Đã Sửa", status: "retired" });
    expect(seen.shared.canEdit).toBe(false);
    expect(seen.refused).toBeInstanceOf(ForbiddenError);
    expect(seen.audits.map((a) => a.action)).toEqual(["course.created", "course.updated"]);
    expect(seen.audits[1].data).toMatchObject({ fields: ["name", "status"] });
  });

  it("shows fees to office roles only; HR and teachers get no fee field at all", async () => {
    for (const role of ["hr", "teacher"] as const) {
      const list = await withTenant(ctx(role), (tx) => listCourses(tx, ctx(role)), app.db);
      expect(list.length).toBeGreaterThan(0);
      for (const c of list) {
        expect(c).not.toHaveProperty("feeVnd");
        expect(c.canEdit).toBe(false);
      }
    }
    for (const role of ["owner", "accountant", "sales", "branch_manager"] as const) {
      const list = await withTenant(ctx(role), (tx) => listCourses(tx, ctx(role)), app.db);
      const mine = new Set(ctx(role).branchIds);
      for (const c of list) expect("feeVnd" in c).toBe(c.branchIds.some((b) => mine.has(b)));
    }
  });

  it("refuses roles that do not manage courses", async () => {
    for (const role of ["teacher", "hr", "accountant", "sales"] as const) {
      await expect(rolledBack(ctx(role), (tx) => createCourse({ tx }, ctx(role), { ...base, branchIds: [ctx(role).branchIds[0]] }))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    }
  });

  it("answers a duplicate name, a stale version and invalid input with error codes", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      const dup = await createCourse({ tx }, owner, { ...base, name: multiBranch.name, branchIds: [B1] });
      const shared = (await listCourses(tx, owner)).find((c) => c.id === multiBranch.id)!;
      const stale = await updateCourse({ tx }, owner, { ...base, id: shared.id, version: shared.version + 5, status: "active", branchIds: shared.branchIds });
      const bad = await createCourse({ tx }, owner, { ...base, length: 0, branchIds: [], feeVnd: "1,5 triệu" });
      return { dup, stale, bad };
    });
    expect(seen.dup).toEqual({ ok: false, error: { code: "courses.name_taken", fields: { name: "courses.name_taken" } } });
    expect(seen.stale).toEqual({ ok: false, error: { code: "conflict.stale" } });
    expect(seen.bad).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { length: "validation.invalid", branchIds: "validation.invalid", feeVnd: "validation.invalid" } } });
  });

  it("refuses edits by roles that do not manage courses; another center's course is not found", async () => {
    const owner = ctx("owner");
    const shared = (await withTenant(owner, (tx) => listCourses(tx, owner), app.db)).find((c) => c.id === multiBranch.id)!;
    const edit = { ...base, id: shared.id, version: shared.version, status: "active", branchIds: shared.branchIds };
    for (const role of ["teacher", "hr", "accountant", "sales"] as const) {
      await expect(rolledBack(ctx(role), (tx) => updateCourse({ tx }, ctx(role), edit))).rejects.toBeInstanceOf(ForbiddenError);
    }
    const u = B.users.find((x) => x.role === "owner")!;
    const otherOwner: StaffContext = { actorType: "user", tenantId: B.id, userId: u.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
    expect(await rolledBack(otherOwner, (tx) => updateCourse({ tx }, otherOwner, edit))).toEqual({ ok: false, error: { code: "not_found" } });
  });

  it("leaves out a list price the user may not read instead of showing it as missing", async () => {
    const bm = ctx("branch_manager"); // branch 1 only
    const list = await withTenant(bm, (tx) => listCourses(tx, bm), app.db);
    const other = list.find((c) => c.id === onlyB2.id)!;
    expect(other).not.toHaveProperty("feeVnd");
    expect(list.find((c) => c.id === multiBranch.id)).toHaveProperty("feeVnd");
  });

  it("only the owner changes where a priced course is offered, and a branch manager cannot send a fee", async () => {
    const owner = ctx("owner");
    const bm = ctx("branch_manager"); // branch 1 only
    // One transaction: the owner prices a branch-1 course, then the branch manager edits it.
    const out = await rolledBack(owner, async (tx) => {
      const created = await createCourse({ tx }, owner, { ...base, name: "Khóa Mẫu Có Giá", branchIds: [B1], feeVnd: "2000000" });
      if (!created.ok) throw new Error(JSON.stringify(created));
      const id = created.data.id;
      await setRequestContext(tx, bm);
      const v = (await listCourses(tx, bm)).find((c) => c.id === id)!;
      const edit = { ...base, name: "Khóa Mẫu Có Giá", id, version: v.version, status: "active" };
      let feeRefused: unknown = null;
      try {
        await updateCourse({ tx }, bm, { ...edit, branchIds: [B1], feeVnd: "1" });
      } catch (e) {
        feeRefused = e;
      }
      // Renaming is fine; the fee stays.
      const renamed = await updateCourse({ tx }, bm, { ...edit, name: "Khóa Mẫu Có Giá Mới", branchIds: [B1] });
      const after = (await listCourses(tx, bm)).find((c) => c.id === id)!;
      return { v, feeRefused, renamed, after };
    });
    expect(out.v).toMatchObject({ canEdit: true, feeVnd: 2_000_000 });
    expect(out.feeRefused).toBeInstanceOf(ForbiddenError);
    expect(out.renamed).toMatchObject({ ok: true });
    expect(out.after).toMatchObject({ name: "Khóa Mẫu Có Giá Mới", feeVnd: 2_000_000 });
  });

  it("a branch manager may not edit a course withdrawn from another branch while a class still runs there (0024)", async () => {
    const owner = ctx("owner");
    const bm = ctx("branch_manager"); // branch 1 only
    const cls = A.records.schedule.classes.find((k) => k.courseId === multiBranch.id && k.branchId === B2)!;
    expect(cls).toBeTruthy();
    const out = await rolledBack(owner, async (tx) => {
      await tx.execute(sql`delete from course_fee where course_id = ${multiBranch.id} and branch_id = ${B2}`);
      await tx.execute(sql`delete from course_branch where course_id = ${multiBranch.id} and branch_id = ${B2}`);
      await setRequestContext(tx, bm);
      const v = (await listCourses(tx, bm)).find((c) => c.id === multiBranch.id)!;
      let refused: unknown = null;
      try {
        await updateCourse({ tx }, bm, { ...base, name: multiBranch.name, id: v.id, version: v.version, status: "active", branchIds: [B1] });
      } catch (e) {
        refused = e;
      }
      return { v, refused };
    });
    expect(out.v.canEdit).toBe(false);
    expect(out.refused).toBeInstanceOf(ForbiddenError);
  });

  it("keeps offers at a closed branch on edit, refuses new ones there, and lets the owner retire a course offered only there", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      const both = await createCourse({ tx }, owner, { ...base, name: "Khóa Mẫu Hai Chi Nhánh", branchIds: [B1, B2], feeVnd: "3000000" });
      const onlyTwo = await createCourse({ tx }, owner, { ...base, name: "Khóa Mẫu Chi Nhánh Hai", branchIds: [B2] });
      if (!both.ok || !onlyTwo.ok) throw new Error("create failed");
      await tx.execute(sql`update branch set status = 'closed' where id = ${B2}`);
      const list = await listCourses(tx, owner);
      const a = list.find((c) => c.id === both.data.id)!;
      const b = list.find((c) => c.id === onlyTwo.data.id)!;
      // The form cannot send the closed branch (its checkbox is disabled).
      const renamed = await updateCourse({ tx }, owner, { ...base, name: "Khóa Mẫu Đổi Tên", id: a.id, version: a.version, status: "active", branchIds: [B1], feeVnd: "3000000" });
      const offers = await tx.execute(sql`select branch_id from course_branch where course_id = ${a.id} order by branch_id`);
      const fees = await tx.execute(sql`select branch_id from course_fee where course_id = ${a.id} order by branch_id`);
      const retired = await updateCourse({ tx }, owner, { ...base, name: "Khóa Mẫu Chi Nhánh Hai", id: b.id, version: b.version, status: "retired", branchIds: [] });
      const fresh = (await listCourses(tx, owner)).find((c) => c.id === b.id)!;
      const addClosed = await createCourse({ tx }, owner, { ...base, name: "Khóa Mẫu Chi Nhánh Đóng", branchIds: [B2] });
      return { renamed, offers, fees, retired, fresh, addClosed };
    });
    expect(seen.renamed).toMatchObject({ ok: true });
    expect(seen.offers).toEqual([{ branch_id: B1 }, { branch_id: B2 }].sort((x, y) => x.branch_id.localeCompare(y.branch_id)));
    expect(seen.fees).toHaveLength(2);
    expect(seen.retired).toMatchObject({ ok: true });
    expect(seen.fresh).toMatchObject({ status: "retired", branchIds: [B2] });
    expect(seen.addClosed).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { branchIds: "validation.invalid" } } });
  });
});
