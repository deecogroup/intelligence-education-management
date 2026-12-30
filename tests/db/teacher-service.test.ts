// Teacher profiles service (issue #36) as the APP role under row-level security: who creates
// and edits profiles (AC3, AC6), one profile per login (AC2), deactivation (AC4), audit
// entries (AC5), the linked login's branches kept in step with the teacher's, and no pay data
// (AC7). Every case rolls back, so the seed stays intact.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createTeacher, listLinkableUsers, listTeacherChoices, listTeachers, updateTeacher, type TeacherView } from "@/features/teachers/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers; // T1: the teacher login, home 1, branches 1+2; T2: home 1; T3: home 2
const teacherLogin = A.users.find((u) => u.role === "teacher")!;
const salesUser = A.users.find((u) => u.role === "sales")!;

function ctx(role: StaffRole, branchIds?: string[]): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? [B1, B2] : u.branchIds) };
}
const owner = () => ctx("owner");
const hr = () => ctx("hr"); // branches 1 and 2
const hrOne = () => ctx("hr", [B1]);
const bmOne = () => ctx("branch_manager"); // branch 1
const bmTwo = () => ctx("branch_manager", [B2]);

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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const audits = (tx: Tx, id: string) =>
  rows<{ action: string; branch_id: string | null; data: Record<string, unknown> }>(
    tx,
    sql`select action, branch_id, data from audit_log where entity_type = 'teacher' and entity_id = ${id} order by id`,
  );
const linksOf = async (tx: Tx, id: string) =>
  (await rows<{ branch_id: string }>(tx, sql`select branch_id from teacher_branch where teacher_id = ${id}`)).map((r) => r.branch_id).sort();
const loginBranches = async (tx: Tx, userId: string) =>
  (await rows<{ branch_id: string }>(tx, sql`select branch_id from user_branch where user_id = ${userId}`)).map((r) => r.branch_id).sort();
/** A new staff login with role teacher at `branches`, inside the rolled-back transaction. */
async function newTeacherLogin(tx: Tx, n: string, status = "active", branches: string[] = []): Promise<string> {
  // Only the owner adds logins (0118): switch to the owner for the insert, then back.
  const [{ ctx: before }] = await rows<{ ctx: Record<string, string> }>(
    tx,
    sql`select json_build_object('tenant_id', current_setting('app.tenant_id', true), 'actor_type', current_setting('app.actor_type', true),
                                 'user_id', current_setting('app.user_id', true), 'role', current_setting('app.role', true),
                                 'branch_ids', current_setting('app.branch_ids', true)) as ctx`,
  );
  await tx.execute(sql`select set_config('app.actor_type', 'user', true), set_config('app.user_id', ${owner().userId}, true),
                              set_config('app.role', 'owner', true), set_config('app.branch_ids', ${owner().branchIds.join(",")}, true)`);
  const [u] = await rows<{ id: string }>(
    tx,
    sql`insert into app_user (tenant_id, email, full_name, role, status)
        values (${A.id}, ${`giao.vien.${n}@mau-a.example`}, ${`Giáo Viên Mẫu ${n}`}, 'teacher', ${status}) returning id`,
  );
  for (const b of branches) await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${u.id}, ${b})`);
  await tx.execute(sql`select set_config('app.actor_type', ${before.actor_type}, true), set_config('app.user_id', ${before.user_id}, true),
                              set_config('app.role', ${before.role}, true), set_config('app.branch_ids', ${before.branch_ids}, true)`);
  return u.id;
}
const viewOf = async (tx: Tx, c: StaffContext, id: string): Promise<TeacherView> => (await listTeachers(tx, c, c.branchIds)).find((t) => t.id === id)!;
const asInput = (v: TeacherView) => ({
  fullName: v.fullName,
  displayName: v.displayName,
  homeBranchId: v.homeBranchId,
  branchIds: v.branchIds,
  levels: v.levels,
  employmentType: v.employmentType ?? "part_time",
  appUserId: v.linkedUser?.id ?? null,
  id: v.id,
  version: v.version,
  isActive: v.isActive,
});
const base = { fullName: "Giáo Viên Kiểm Thử", displayName: "Cô Mẫu", levels: ["Starters", "B1"], employmentType: "part_time" };

describe("creating a teacher profile (AC1, AC2, AC5)", () => {
  it("the owner adds a profile with branches and a linked login; the login gets those branches; audited", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      const login = await newTeacherLogin(tx, "mot");
      const offered = await listLinkableUsers(tx, owner());
      const created = await createTeacher({ tx }, owner(), { ...base, homeBranchId: B1, branchIds: [B2], appUserId: login });
      if (!created.ok) throw new Error(JSON.stringify(created));
      const id = created.data.id;
      return {
        login,
        offered: offered.map((u) => u.id),
        view: await viewOf(tx, owner(), id),
        links: await linksOf(tx, id),
        loginBranches: await loginBranches(tx, login),
        audits: await audits(tx, id),
        offeredAfter: (await listLinkableUsers(tx, owner())).map((u) => u.id),
      };
    });
    // Only active, unlinked teacher logins are offered: not the seed teacher (linked to T1), not sales.
    expect(seen.offered).toContain(seen.login);
    expect(seen.offered).not.toContain(teacherLogin.id);
    expect(seen.offered).not.toContain(salesUser.id);
    expect(seen.offeredAfter).not.toContain(seen.login);
    expect(seen.view).toMatchObject({
      fullName: "Giáo Viên Kiểm Thử",
      displayName: "Cô Mẫu",
      homeBranchId: B1,
      levels: ["Starters", "B1"],
      employmentType: "part_time",
      isActive: true,
      canEdit: true,
      linkedUser: { id: seen.login, email: "giao.vien.mot@mau-a.example" },
    });
    // The home branch is always taught at.
    expect(seen.links).toEqual([B1, B2].sort());
    expect(seen.loginBranches).toEqual([B1, B2].sort());
    expect(seen.audits).toEqual([
      {
        action: "teacher.created",
        branch_id: B1,
        data: {
          homeBranchId: B1,
          branchIds: [B1, B2],
          employmentType: "part_time",
          appUserId: seen.login,
          loginBranchesAdded: [B1, B2],
          loginBranchesRemoved: [],
        },
      },
    ]);
    // AC7: no pay data in the view.
    // The only allowed match is the menu permission flag, which must be a plain boolean (no pay data under it).
    const { canViewPayRates, ...rest } = seen.view;
    expect(typeof canViewPayRates).toBe("boolean");
    expect(Object.keys(rest).some((k) => /pay|rate|salary|vnd/i.test(k))).toBe(false);
  });

  it("a login already linked to a profile, or a user who is not an active teacher, cannot be linked (AC2)", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      const invited = await newTeacherLogin(tx, "hai", "invited");
      return {
        taken: await createTeacher({ tx }, owner(), { ...base, homeBranchId: B1, branchIds: [B1], appUserId: teacherLogin.id }),
        sales: await createTeacher({ tx }, owner(), { ...base, homeBranchId: B1, branchIds: [B1], appUserId: salesUser.id }),
        invited: await createTeacher({ tx }, owner(), { ...base, homeBranchId: B1, branchIds: [B1], appUserId: invited }),
        relink: await updateTeacher({ tx }, owner(), { ...asInput(await viewOf(tx, owner(), T2.id)), appUserId: teacherLogin.id }),
        // The database's unique key is the backstop.
        db: await tx
          .execute(sql`savepoint s`)
          .then(() => tx.execute(sql`update teacher set app_user_id = ${teacherLogin.id} where id = ${T3.id}`))
          .then(
            () => "updated",
            (e: { cause?: { constraint_name?: string } }) => e.cause?.constraint_name,
          )
          .finally(() => tx.execute(sql`rollback to savepoint s`)),
      };
    });
    expect(seen.taken).toEqual({ ok: false, error: { code: "teachers.user_taken", fields: { appUserId: "teachers.user_taken" } } });
    expect(seen.relink).toEqual({ ok: false, error: { code: "teachers.user_taken", fields: { appUserId: "teachers.user_taken" } } });
    expect(seen.sales).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { appUserId: "validation.invalid" } } });
    expect(seen.invited).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { appUserId: "validation.invalid" } } });
    expect(seen.db).toBe("teacher_tenant_app_user_key");
  });

  it("HR and branch managers add teachers only at branches they hold", async () => {
    const seen = await rolledBack(bmOne(), async (tx) => {
      const ok = await createTeacher({ tx }, bmOne(), { ...base, homeBranchId: B1, branchIds: [B1] });
      const otherHome = await createTeacher({ tx }, bmOne(), { ...base, homeBranchId: B2, branchIds: [B2] }).catch((e) => e);
      const otherBranch = await createTeacher({ tx }, bmOne(), { ...base, homeBranchId: B1, branchIds: [B1, B2] }).catch((e) => e);
      return { ok, otherHome, otherBranch };
    });
    expect(seen.ok).toMatchObject({ ok: true });
    expect(seen.otherHome).toBeInstanceOf(ForbiddenError);
    expect(seen.otherBranch).toBeInstanceOf(ForbiddenError);
  });
});

describe("who may see and change a profile (AC3, AC6)", () => {
  it("sales, accountants and teachers are refused (403) on list, create and edit", async () => {
    for (const role of ["sales", "accountant", "teacher"] as const) {
      const c = ctx(role);
      const seen = await rolledBack(c, async (tx) => ({
        list: await listTeachers(tx, c, c.branchIds).catch((e) => e),
        create: await createTeacher({ tx }, c, { ...base, homeBranchId: B1, branchIds: [B1] }).catch((e) => e),
        edit: await updateTeacher({ tx }, c, { ...base, homeBranchId: T1.homeBranchId, branchIds: T1.branchIds, id: T1.id, version: 1, isActive: true }).catch(
          (e) => e,
        ),
        users: await listLinkableUsers(tx, c).catch((e) => e),
      }));
      for (const r of Object.values(seen)) expect(r, role).toBeInstanceOf(ForbiddenError);
    }
  });

  it("HR or a branch manager with none of the teacher's branches does not see it and gets not_found", async () => {
    for (const c of [hrOne(), bmOne()]) {
      const seen = await rolledBack(c, async (tx) => ({
        listed: (await listTeachers(tx, c, c.branchIds)).map((t) => t.id),
        edit: await updateTeacher({ tx }, c, { ...base, homeBranchId: B2, branchIds: [B2], id: T3.id, version: 1, isActive: true }),
      }));
      expect(seen.listed).not.toContain(T3.id);
      expect(seen.listed).toEqual(expect.arrayContaining([T1.id, T2.id]));
      expect(seen.edit).toEqual({ ok: false, error: { code: "not_found" } });
    }
  });

  it("a manager of another of the teacher's branches sees the profile read-only and cannot change it (403)", async () => {
    const c = bmTwo();
    const seen = await rolledBack(c, async (tx) => {
      const v = await viewOf(tx, c, T1.id);
      const edit = await updateTeacher({ tx }, c, { ...asInput(v), fullName: "Tên Khác" }).catch((e) => e);
      const dropBranch = await updateTeacher({ tx }, c, { ...asInput(v), branchIds: [B1] }).catch((e) => e);
      const moveHome = await updateTeacher({ tx }, c, { ...asInput(v), homeBranchId: B2 }).catch((e) => e);
      // The database refuses the same, whatever the app does (teacher_branch policies, 0015).
      const rlsDelete = await rows(tx, sql`delete from teacher_branch where teacher_id = ${T1.id} and branch_id = ${B2} returning 1`);
      const rlsUpdate = await rows(tx, sql`update teacher set home_branch_id = ${B2} where id = ${T1.id} returning 1`);
      return { v, edit, dropBranch, moveHome, rlsDelete: rlsDelete.length, rlsUpdate: rlsUpdate.length };
    });
    expect(seen.v).toMatchObject({ canEdit: false, homeBranchId: B1 });
    expect(seen.edit).toBeInstanceOf(ForbiddenError);
    expect(seen.dropBranch).toBeInstanceOf(ForbiddenError);
    expect(seen.moveHome).toBeInstanceOf(ForbiddenError);
    expect(seen.rlsDelete).toBe(0);
    expect(seen.rlsUpdate).toBe(0);
  });

  it("the home manager of one branch edits details; other branches of the teacher are kept, and adding one is refused", async () => {
    const c = bmOne();
    const seen = await rolledBack(c, async (tx) => {
      const t1 = await viewOf(tx, c, T1.id);
      // Leaving out branch 2 (not theirs) does not remove it.
      const renamed = await updateTeacher({ tx }, c, { ...asInput(t1), fullName: "Giáo Viên Đổi Tên", branchIds: [B1] });
      const t2 = await viewOf(tx, c, T2.id);
      const addOther = await updateTeacher({ tx }, c, { ...asInput(t2), branchIds: [B1, B2] }).catch((e) => e);
      return { renamed, links: await linksOf(tx, T1.id), addOther, audits: await audits(tx, T1.id) };
    });
    expect(seen.renamed).toEqual({ ok: true, data: { id: T1.id } });
    expect(seen.links).toEqual([B1, B2].sort());
    expect(seen.addOther).toBeInstanceOf(ForbiddenError);
    expect(seen.audits.map((a) => [a.action, a.data.fields])).toEqual([["teacher.updated", ["fullName"]]]);
  });

  it("HR of both branches moves the home branch and branches; audited with the changed fields", async () => {
    const seen = await rolledBack(hr(), async (tx) => {
      const v = await viewOf(tx, hr(), T2.id);
      const moved = await updateTeacher({ tx }, hr(), { ...asInput(v), homeBranchId: B2, branchIds: [B1, B2], levels: ["B1", "B2"] });
      const after = await viewOf(tx, hr(), T2.id);
      return { moved, after, audits: await audits(tx, T2.id) };
    });
    expect(seen.moved).toMatchObject({ ok: true });
    expect(seen.after).toMatchObject({ homeBranchId: B2, levels: ["B1", "B2"] });
    expect([...seen.after.branchIds].sort()).toEqual([B1, B2].sort());
    expect(seen.audits).toEqual([
      {
        action: "teacher.updated",
        branch_id: B2,
        data: {
          fields: ["homeBranchId", "levels", "branchIds"],
          homeBranchId: B2,
          branchIds: [B2, B1],
          isActive: true,
          appUserId: null,
          loginBranchesAdded: [],
          loginBranchesRemoved: [],
        },
      },
    ]);
  });

  it("a stale version answers conflict.stale", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      const v = await viewOf(tx, owner(), T3.id);
      await updateTeacher({ tx }, owner(), { ...asInput(v), fullName: "Lần Một" });
      return updateTeacher({ tx }, owner(), { ...asInput(v), fullName: "Lần Hai" });
    });
    expect(seen).toEqual({ ok: false, error: { code: "conflict.stale" } });
  });
});

describe("branches and the linked login", () => {
  it("adding and removing a branch of a linked teacher adds and removes the login's branch in the same transaction", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      const login = await newTeacherLogin(tx, "ba");
      let v = await viewOf(tx, owner(), T3.id); // home 2, no classes at branch 1
      const linked = await updateTeacher({ tx }, owner(), { ...asInput(v), appUserId: login });
      const afterLink = await loginBranches(tx, login);
      v = await viewOf(tx, owner(), T3.id);
      await updateTeacher({ tx }, owner(), { ...asInput(v), branchIds: [B1, B2] });
      const afterAdd = await loginBranches(tx, login);
      v = await viewOf(tx, owner(), T3.id);
      await updateTeacher({ tx }, owner(), { ...asInput(v), branchIds: [B2] });
      const afterRemove = await loginBranches(tx, login);
      return { linked, afterLink, afterAdd, afterRemove, audits: await audits(tx, T3.id) };
    });
    expect(seen.linked).toMatchObject({ ok: true });
    expect(seen.afterLink).toEqual([B2]);
    expect(seen.afterAdd).toEqual([B1, B2].sort());
    expect(seen.afterRemove).toEqual([B2]);
    // S3: the login's branch changes are in the audit entries (ids only).
    expect(seen.audits.map((a) => [a.data.fields, a.data.loginBranchesAdded, a.data.loginBranchesRemoved])).toEqual([
      [["appUserId"], [B2], []],
      [["branchIds"], [B1], []],
      [["branchIds"], [], [B1]],
    ]);
  });

  it("a login is offered and accepted only by someone who manages one of its branches (owner: all)", async () => {
    for (const c of [hrOne(), bmOne()]) {
      const seen = await rolledBack(c, async (tx) => {
        const atOne = await newTeacherLogin(tx, "b1", "active", [B1]);
        const atTwo = await newTeacherLogin(tx, "b2", "active", [B2]);
        const nowhere = await newTeacherLogin(tx, "khong");
        return {
          ids: { atOne, atTwo, nowhere },
          offered: (await listLinkableUsers(tx, c)).map((u) => u.id),
          byOwner: (await listLinkableUsers(tx, owner())).map((u) => u.id),
          createTwo: await createTeacher({ tx }, c, { ...base, homeBranchId: B1, branchIds: [B1], appUserId: atTwo }),
          createNowhere: await createTeacher({ tx }, c, { ...base, homeBranchId: B1, branchIds: [B1], appUserId: nowhere }),
          editTwo: await updateTeacher({ tx }, c, { ...asInput(await viewOf(tx, c, T2.id)), appUserId: atTwo }),
          createOne: await createTeacher({ tx }, c, { ...base, homeBranchId: B1, branchIds: [B1], appUserId: atOne }),
          atTwoBranches: await loginBranches(tx, atTwo),
        };
      });
      expect(seen.offered, c.role).toContain(seen.ids.atOne);
      expect(seen.offered, c.role).not.toContain(seen.ids.atTwo);
      expect(seen.offered, c.role).not.toContain(seen.ids.nowhere);
      expect(seen.byOwner).toEqual(expect.arrayContaining(Object.values(seen.ids)));
      const invalid = { ok: false, error: { code: "validation.invalid", fields: { appUserId: "validation.invalid" } } };
      expect(seen.createTwo, c.role).toEqual(invalid);
      expect(seen.createNowhere, c.role).toEqual(invalid);
      expect(seen.editTwo, c.role).toEqual(invalid);
      expect(seen.createOne, c.role).toMatchObject({ ok: true });
      expect(seen.atTwoBranches).toEqual([B2]);
    }
  });

  it("an editor of one branch cannot change the login of a teacher who also teaches elsewhere (B1)", async () => {
    for (const c of [hrOne(), bmOne()]) {
      const seen = await rolledBack(c, async (tx) => {
        const login = await newTeacherLogin(tx, "lien-ket", "active", [B1]);
        const t1 = await viewOf(tx, c, T1.id); // home 1, branches 1 and 2, linked to the seed login
        const relink = await updateTeacher({ tx }, c, { ...asInput(t1), appUserId: login });
        const unlink = await updateTeacher({ tx }, c, { ...asInput(t1), appUserId: null });
        // A teacher only at the editor's branch may be linked; the login gets that branch only.
        const t2 = await viewOf(tx, c, T2.id);
        const linkOwn = await updateTeacher({ tx }, c, { ...asInput(t2), appUserId: login });
        return {
          t1,
          relink,
          unlink,
          linkOwn,
          loginBranches: await loginBranches(tx, login),
          seedLoginBranches: await loginBranches(tx, teacherLogin.id),
          t1Login: (await viewOf(tx, owner(), T1.id)).linkedUser?.id,
          t2Audits: await audits(tx, T2.id),
        };
      });
      const refused = { ok: false, error: { code: "teachers.link_needs_all_branches", fields: { appUserId: "teachers.link_needs_all_branches" } } };
      // N3: the other branch is counted, not named.
      expect(seen.t1, c.role).toMatchObject({ branchIds: [B1], otherBranchCount: 1, canEdit: true });
      expect(seen.relink, c.role).toEqual(refused);
      expect(seen.unlink, c.role).toEqual(refused);
      expect(seen.t1Login).toBe(teacherLogin.id);
      expect(seen.loginBranches).toEqual([B1]);
      expect(seen.seedLoginBranches).toEqual([B1, B2].sort());
      expect(seen.linkOwn, c.role).toMatchObject({ ok: true });
      expect(seen.t2Audits.map((a) => a.data)).toEqual([
        expect.objectContaining({ fields: ["appUserId"], appUserId: expect.any(String), loginBranchesAdded: [], loginBranchesRemoved: [] }),
      ]);
    }
  });

  it("the owner links a login to a teacher of several branches; the login gets all of them", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      const login = await newTeacherLogin(tx, "chu", "active", [B1]);
      const t1 = await viewOf(tx, owner(), T1.id);
      const relink = await updateTeacher({ tx }, owner(), { ...asInput(t1), appUserId: login });
      return { t1, relink, loginBranches: await loginBranches(tx, login), audits: await audits(tx, T1.id) };
    });
    expect(seen.t1).toMatchObject({ otherBranchCount: 0 });
    expect(seen.relink).toMatchObject({ ok: true });
    expect(seen.loginBranches).toEqual([B1, B2].sort());
    expect(seen.audits.map((a) => [a.data.loginBranchesAdded, a.data.loginBranchesRemoved])).toEqual([[[B2], []]]);
  });

  it("a branch where the teacher still has a planned class is not removed", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      const v = await viewOf(tx, owner(), T1.id); // class TN1-B at branch 2
      return { result: await updateTeacher({ tx }, owner(), { ...asInput(v), branchIds: [B1] }), links: await linksOf(tx, T1.id) };
    });
    expect(seen.result).toEqual({ ok: false, error: { code: "teachers.branch_in_use", fields: { branchIds: "teachers.branch_in_use" } } });
    expect(seen.links).toEqual([B1, B2].sort());
  });
});

describe("deactivation (AC4)", () => {
  it("a deactivated teacher is not offered for new classes and the database refuses one; existing classes keep them", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      const before = (await listTeacherChoices(tx, owner(), B1)).map((t) => t.id);
      const v = await viewOf(tx, owner(), T2.id);
      const result = await updateTeacher({ tx }, owner(), { ...asInput(v), isActive: false });
      const after = (await listTeacherChoices(tx, owner(), B1)).map((t) => t.id);
      const kept = await rows<{ teacher_id: string }>(tx, sql`select teacher_id from class where teacher_id = ${T2.id}`);
      const seedClass = sc.classes.find((c) => c.teacherId === T2.id)!;
      await tx.execute(sql`savepoint s`);
      const refused = await tx
        .execute(
          sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
              values (${A.id}, ${B1}, ${seedClass.courseId}, 'NEW-36', 'Lớp mới (Mẫu)', ${T2.id}, '2027-01-04', 10)`,
        )
        .then(
          () => "inserted",
          (e: { cause?: { message?: string } }) => e.cause?.message,
        );
      await tx.execute(sql`rollback to savepoint s`);
      return { before, result, after, kept: kept.length, refused, audits: await audits(tx, T2.id) };
    });
    expect(seen.before).toContain(T2.id);
    expect(seen.result).toMatchObject({ ok: true });
    expect(seen.after).not.toContain(T2.id);
    expect(seen.after).toContain(T1.id);
    expect(seen.kept).toBeGreaterThan(0);
    expect(seen.refused).toMatch(/teacher is not active/);
    expect(seen.audits.map((a) => [a.data.fields, a.data.isActive])).toEqual([[["isActive"], false]]);
  });

  it("only class planners choose teachers, at their own branches", async () => {
    for (const role of ["hr", "accountant", "teacher"] as const) {
      await expect(rolledBack(ctx(role), (tx) => listTeacherChoices(tx, ctx(role), B1))).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(rolledBack(ctx("sales"), (tx) => listTeacherChoices(tx, ctx("sales"), B1))).rejects.toBeInstanceOf(ForbiddenError);
    const choices = await rolledBack(ctx("sales"), (tx) => listTeacherChoices(tx, ctx("sales"), B2));
    expect(choices.map((t) => t.id).sort()).toEqual([T1.id, T3.id].sort());
  });
});

describe("teacher phone and email (#177)", () => {
  it("are read and edited by the owner, HR and the home branch manager; other roles see no contact; audit names fields only", async () => {
    const o = owner();
    const seen = await rolledBack(o, async (tx) => {
      const before = await viewOf(tx, o, T2.id);
      const set = await updateTeacher({ tx }, o, { ...asInput(before), phone: "0100 000 321", email: " GV.Mau@Example.TEST " });
      const after = await viewOf(tx, o, T2.id);
      // An absent phone and email leave the contact as it is; an empty one clears it.
      const kept = await updateTeacher({ tx }, o, { ...asInput(after), fullName: "Giáo Viên Đổi Tên" });
      const again = await viewOf(tx, o, T2.id);
      const cleared = await updateTeacher({ tx }, o, { ...asInput(again), phone: "", email: null });
      const gone = await viewOf(tx, o, T2.id);
      const bad = await updateTeacher({ tx }, o, { ...asInput(gone), phone: "không phải số" });
      return { before, set, after, kept, again, cleared, gone, bad, audits: await audits(tx, T2.id) };
    });
    expect(seen.before.contact).toEqual({ phone: null, email: null });
    expect(seen.set).toMatchObject({ ok: true });
    expect(seen.after.contact).toEqual({ phone: "0100000321", email: "gv.mau@example.test" });
    expect(seen.again.contact).toEqual({ phone: "0100000321", email: "gv.mau@example.test" });
    expect(seen.gone.contact).toEqual({ phone: null, email: null });
    expect(seen.bad).toMatchObject({ ok: false });
    expect(seen.audits.map((a) => a.data.fields)).toEqual([["phone", "email"], ["fullName"], ["phone", "email"]]);
    expect(JSON.stringify(seen.audits)).not.toMatch(/0100000|example\.test/);
  });

  it("HR reads it; a branch manager of the teacher's branch reads it; the contact is null for a reader without the right", async () => {
    const seen = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`insert into teacher_contact (tenant_id, teacher_id, phone) values (${A.id}, ${T2.id}, '0100000322')`);
      return { owner: (await viewOf(tx, owner(), T2.id)).contact };
    });
    expect(seen.owner).toEqual({ phone: "0100000322", email: null });
    for (const c of [hr(), bmOne()]) {
      const contact = await rolledBack(owner(), async (tx) => {
        await tx.execute(sql`insert into teacher_contact (tenant_id, teacher_id, phone) values (${A.id}, ${T2.id}, '0100000322')`);
        await tx.execute(sql`select set_config('app.user_id', ${c.userId}, true), set_config('app.role', ${c.role}, true), set_config('app.branch_ids', ${c.branchIds.join(",")}, true)`);
        return (await viewOf(tx, c, T2.id)).contact;
      });
      expect(contact).toEqual({ phone: "0100000322", email: null });
    }
  });
});
