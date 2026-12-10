// Class test sheets and scores (issue #173, drizzle/0116_class_assessments.sql) and the portal
// results read path (#174). Runs as the APP role (iem_app) against the seed
// (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and teacher at both. Every case rolls back; nothing is committed.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0115, ROLLBACK_0115 } from "./rollback-0115";
import { CLEAR_0116, DOWN_0116, REAPPLY_0116, ROLLBACK_0116 } from "./rollback-0116";
import { REAPPLY_0117, ROLLBACK_0117 } from "./rollback-0117";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const userId = (role: StaffRole, t = A) => user(role, t).id;
const ctx = (role: StaffRole, branchIds?: string[], t = A): RequestContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const TEACHER_PROFILE = sc.teachers.find((x) => x.appUserId === userId("teacher"))!;
const taughtBy = (classId: string) =>
  sc.classes.find((c) => c.id === classId)!.teacherId === TEACHER_PROFILE.id ||
  sc.sessions.some((s) => s.classId === classId && (s.teacherId === TEACHER_PROFILE.id || s.substituteTeacherId === TEACHER_PROFILE.id));
const TEACHER_CLASS = sc.classes.find((c) => c.teacherId === TEACHER_PROFILE.id && sc.classEnrolments.some((ce) => ce.classId === c.id))!;
const OTHER_CLASS = sc.classes.find((c) => !taughtBy(c.id) && sc.classEnrolments.some((ce) => ce.classId === c.id))!;
/** A class at branch 2 (the branch manager of branch 1 does not hold it). */
const B2_CLASS = sc.classes.find((c) => c.branchId === B2)!;
/** A roster place of the teacher's class and the day it starts (the sheets' test day). */
const PLACE = sc.classEnrolments.find((ce) => ce.classId === TEACHER_CLASS.id && ce.leftOn === null)!;
const DAY = PLACE.joinedOn;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
/** Runs a statement in a savepoint: "ok", or the SQLSTATE and constraint of the failure. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? (e as { code?: string; constraint_name?: string });
    return c.constraint_name ? `${c.code}:${c.constraint_name}` : String(c.code);
  }
}
const count = async (tx: Tx, table: string, where = sql`true`) =>
  (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)} where ${where}`)).n;
const changed = async (tx: Tx, q: ReturnType<typeof sql>) => (await rows(tx, q)).length;

const sheetSql = (classId: string, branchId: string, max = "10", scale = "Thang điểm 10 (mẫu)", kind = "mid_course") =>
  sql`insert into class_assessment (tenant_id, branch_id, class_id, kind, assessed_on, max_score, scale)
      values (${A.id}, ${branchId}, ${classId}, ${kind}, ${DAY}::date, ${max}::numeric, ${scale}) returning id`;
const newSheet = async (tx: Tx, classId = TEACHER_CLASS.id, branchId = TEACHER_CLASS.branchId, max = "10") =>
  (await one<{ id: string }>(tx, sheetSql(classId, branchId, max))).id;
/** A result on a sheet: copies the sheet's columns (as the #173 service does). */
const resultSql = (sheetId: string, studentId: string, score: string | null, over: { max?: string; scale?: string } = {}) =>
  sql`insert into assessment (tenant_id, branch_id, student_id, kind, class_id, class_assessment_id, assessed_on, score, max_score, scale, level, teacher_comment)
      select ca.tenant_id, ca.branch_id, ${studentId}, ca.kind, ca.class_id, ca.id, ca.assessed_on, ${score}::numeric,
             coalesce(${over.max ?? null}::numeric, ca.max_score), coalesce(${over.scale ?? null}::text, ca.scale), 'B1', 'Tiến bộ tốt (mẫu)'
        from class_assessment ca where ca.id = ${sheetId} returning id`;

describe("class_assessment: teachers of the class, owner and branch managers write (#173 AC1, AC2)", () => {
  it("the class teacher adds a sheet and scores per roster student; out-of-scale scores are refused", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => {
      const sheet = await newSheet(tx);
      const out: Record<string, unknown> = {};
      out.createdBy = (await one<{ u: string }>(tx, sql`select created_by as u from class_assessment where id = ${sheet}`)).u;
      out.save = await attempt(tx, resultSql(sheet, PLACE.studentId, "8.5"));
      out.twice = await attempt(tx, resultSql(sheet, PLACE.studentId, "7"));
      out.above = await attempt(tx, resultSql(sheet, PLACE.studentId, "10.01"));
      out.negative = await attempt(tx, resultSql(sheet, PLACE.studentId, "-1"));
      // A result must carry its sheet's scale (another, empty sheet: no result of the student yet).
      const fresh = await newSheet(tx);
      out.otherScale = await attempt(tx, resultSql(fresh, PLACE.studentId, "5", { max: "100" }));
      out.otherLabel = await attempt(tx, resultSql(fresh, PLACE.studentId, "5", { scale: "Khác" }));
      out.updateAbove = await attempt(tx, sql`update assessment set score = 11 where class_assessment_id = ${sheet}`);
      out.moveOff = await attempt(tx, sql`update assessment set max_score = 20 where class_assessment_id = ${sheet}`);
      out.badKind = await attempt(tx, sheetSql(TEACHER_CLASS.id, TEACHER_CLASS.branchId, "10", "x", "placement"));
      out.zeroMax = await attempt(tx, sheetSql(TEACHER_CLASS.id, TEACHER_CLASS.branchId, "0"));
      out.blankLabel = await attempt(tx, sheetSql(TEACHER_CLASS.id, TEACHER_CLASS.branchId, "10", " "));
      out.otherClass = await attempt(tx, sheetSql(OTHER_CLASS.id, OTHER_CLASS.branchId));
      out.wrongBranch = await attempt(tx, sheetSql(TEACHER_CLASS.id, TEACHER_CLASS.branchId === B1 ? B2 : B1));
      return out;
    });
    expect(r).toEqual({
      createdBy: userId("teacher"),
      save: "ok",
      twice: "23505:assessment_tenant_sheet_student_key",
      above: "23514:assessment_score_check",
      negative: "23514:assessment_score_check",
      otherScale: "23503:assessment_class_assessment_fk",
      otherLabel: "23503:assessment_class_assessment_fk",
      updateAbove: "23514:assessment_score_check",
      // A linked result keeps its sheet's scale: change the sheet instead.
      moveOff: "23503:assessment_class_assessment_fk",
      badKind: "23514:class_assessment_kind_check",
      zeroMax: "23514:class_assessment_max_score_check",
      blankLabel: "23514:class_assessment_scale_check",
      otherClass: "42501",
      wrongBranch: expect.stringMatching(/^(42501|23503)/),
    });
  });

  it("owner and branch manager add sheets; HR, accountant, sales, the system and another branch cannot", async () => {
    const r: Record<string, string> = {};
    for (const role of ["owner", "branch_manager", "hr", "accountant", "sales"] as const) {
      r[role] = await inRollback(ctx(role), (tx) => attempt(tx, sheetSql(TEACHER_CLASS.id, TEACHER_CLASS.branchId)));
    }
    r.system = await inRollback(SYSTEM, (tx) => attempt(tx, sheetSql(TEACHER_CLASS.id, TEACHER_CLASS.branchId)));
    r.managerOtherBranch = await inRollback(ctx("branch_manager"), (tx) => attempt(tx, sheetSql(B2_CLASS.id, B2)));
    expect(TEACHER_CLASS.branchId).toBe(B1);
    expect(r).toEqual({
      owner: "ok",
      branch_manager: "ok",
      hr: "42501",
      accountant: "42501",
      sales: "42501",
      system: "42501",
      managerOtherBranch: "42501",
    });
  });
});

describe("class_assessment reads: student-records roles and the class's teachers; HR none (#173 AC3, AC4)", () => {
  it("another teacher's sheet is invisible (404), HR sees no sheet or result, branches and tenants are isolated", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const own = await newSheet(tx);
      await tx.execute(resultSql(own, PLACE.studentId, "9"));
      const other = await newSheet(tx, OTHER_CLASS.id, OTHER_CLASS.branchId);
      const b2 = await newSheet(tx, B2_CLASS.id, B2);
      const ids = [own, other, b2];
      const sheets = sql`id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`;
      const results = sql`class_assessment_id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`;
      const out: Record<string, unknown> = {};
      for (const role of ["teacher", "hr", "accountant", "sales", "branch_manager"] as const) {
        await as(tx, ctx(role));
        out[role] = [await count(tx, "class_assessment", sheets), await count(tx, "assessment", results)];
      }
      await as(tx, ctx("teacher"));
      out.teacherSheetOther = (await rows(tx, sql`select * from app_class_assessment_sheet(${other})`)).length;
      out.teacherUpdateOther = await changed(tx, sql`update class_assessment set scale = 'x' where id = ${other} returning 1`);
      out.teacherDeleteOther = await changed(tx, sql`delete from class_assessment where id = ${other} returning 1`);
      await as(tx, ctx("hr"));
      out.hrSheet = (await rows(tx, sql`select * from app_class_assessment_sheet(${own})`)).length;
      await as(tx, anonymousContext(A.id));
      out.anonymous = [await count(tx, "class_assessment", sheets), await count(tx, "assessment", results)];
      out.anonymousSheet = (await rows(tx, sql`select * from app_class_assessment_sheet(${own})`)).length;
      await as(tx, SYSTEM);
      out.system = [await count(tx, "class_assessment", sheets), await count(tx, "assessment", results)];
      await as(tx, ctx("owner", undefined, B));
      out.otherTenant = [await count(tx, "class_assessment", sheets), await count(tx, "assessment", results)];
      out.otherTenantSheet = (await rows(tx, sql`select * from app_class_assessment_sheet(${own})`)).length;
      return out;
    });
    const classes = [TEACHER_CLASS, OTHER_CLASS, B2_CLASS];
    const at = (branch: string) => classes.filter((c) => c.branchId === branch).length;
    const ownResultAt = (branch: string) => (TEACHER_CLASS.branchId === branch ? 1 : 0);
    expect(r).toEqual({
      teacher: [classes.filter((c) => taughtBy(c.id)).length, 1],
      hr: [0, 0],
      accountant: [3, 1],
      // Sales hold branch 2 only, the branch manager branch 1 only.
      sales: [at(B2), ownResultAt(B2)],
      branch_manager: [at(B1), ownResultAt(B1)],
      teacherSheetOther: 0,
      teacherUpdateOther: 0,
      teacherDeleteOther: 0,
      hrSheet: 0,
      anonymous: [0, 0],
      anonymousSheet: 0,
      system: [0, 0],
      otherTenant: [0, 0],
      otherTenantSheet: 0,
    });
  });
});


describe("changing and deleting sheets (#173)", () => {
  it("a sheet change moves every result (also the owner's under a teacher's sheet); a smaller scale than a score is refused", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => {
      const sheet = await newSheet(tx);
      await tx.execute(resultSql(sheet, PLACE.studentId, "8"));
      const second = sc.classEnrolments.find((ce) => ce.classId === TEACHER_CLASS.id && ce.studentId !== PLACE.studentId);
      if (second) {
        await as(tx, ctx("owner"));
        await tx.execute(resultSql(sheet, second.studentId, "6"));
        await as(tx, ctx("teacher"));
      }
      const out: Record<string, unknown> = {};
      out.shrink = await attempt(tx, sql`update class_assessment set max_score = 7.5 where id = ${sheet}`);
      out.change = await changed(
        tx,
        sql`update class_assessment set max_score = 100, scale = 'Thang điểm 100 (mẫu)', kind = 'end_of_course', assessed_on = assessed_on + 1 where id = ${sheet} returning 1`,
      );
      await as(tx, ctx("owner"));
      out.results = await rows(
        tx,
        sql`select distinct a.max_score::text as max, a.scale, a.kind, (a.assessed_on = ${DAY}::date + 1) as moved
              from assessment a where a.class_assessment_id = ${sheet}`,
      );
      out.resultCount = await count(tx, "assessment", sql`class_assessment_id = ${sheet}`);
      out.ownerEntryKept = second
        ? (await one<{ ok: boolean }>(tx, sql`select entered_by = ${userId("owner")} as ok from assessment where class_assessment_id = ${sheet} and student_id = ${second.studentId}`)).ok
        : true;
      out.deleteWithResults = await attempt(tx, sql`delete from class_assessment where id = ${sheet}`);
      out.second = Boolean(second);
      return out;
    });
    expect(r).toMatchObject({
      shrink: "23514:assessment_score_check",
      change: 1,
      results: [{ max: "100.00", scale: "Thang điểm 100 (mẫu)", kind: "end_of_course", moved: true }],
      ownerEntryKept: true,
      deleteWithResults: "23503:assessment_class_assessment_fk",
    });
    expect(r.resultCount).toBe(r.second ? 2 : 1);
  });

  it("a teacher changes or deletes only a sheet they created; the owner and the branch manager any; the teacher never another's result", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const byOwner = await newSheet(tx);
      await tx.execute(resultSql(byOwner, PLACE.studentId, "5"));
      const empty = await newSheet(tx);
      await as(tx, ctx("teacher"));
      const own = await newSheet(tx);
      const out: Record<string, unknown> = {};
      out.updateOwners = await changed(tx, sql`update class_assessment set scale = 'Khác (mẫu)' where id = ${byOwner} returning 1`);
      out.deleteOwners = await changed(tx, sql`delete from class_assessment where id = ${empty} returning 1`);
      out.updateOwnersResult = await changed(tx, sql`update assessment set score = 6 where class_assessment_id = ${byOwner} returning 1`);
      out.readOwnersResult = await count(tx, "assessment", sql`class_assessment_id = ${byOwner}`);
      out.updateOwn = await changed(tx, sql`update class_assessment set scale = 'Khác (mẫu)' where id = ${own} returning 1`);
      out.createdByKept = (await one<{ u: string }>(tx, sql`select created_by as u from class_assessment where id = ${own}`)).u === userId("teacher");
      out.deleteOwn = await changed(tx, sql`delete from class_assessment where id = ${own} returning 1`);
      await as(tx, ctx("branch_manager"));
      out.managerUpdate = await changed(tx, sql`update class_assessment set scale = 'BM (mẫu)' where id = ${byOwner} returning 1`);
      out.managerDelete = await changed(tx, sql`delete from class_assessment where id = ${empty} returning 1`);
      await as(tx, ctx("accountant"));
      out.accountantUpdate = await changed(tx, sql`update class_assessment set scale = 'x' where id = ${byOwner} returning 1`);
      return out;
    });
    expect(r).toEqual({
      updateOwners: 0,
      deleteOwners: 0,
      updateOwnersResult: 0,
      readOwnersResult: 1,
      updateOwn: 1,
      createdByKept: true,
      deleteOwn: 1,
      managerUpdate: 1,
      managerDelete: 1,
      accountantUpdate: 0,
    });
  });
});

type SheetRow = {
  student_id: string;
  student_code: string | null;
  full_name: string | null;
  on_roster: boolean;
  assessment_id: string | null;
  score: string | null;
  entered_by_me: boolean;
  can_write: boolean;
};

describe("app_class_assessment_sheet (#173 AC1)", () => {
  it("lists the roster on the test day with each result and whether the caller may write it", async () => {
    const onDay = sc.classEnrolments.filter(
      (ce) => ce.classId === TEACHER_CLASS.id && ce.joinedOn <= DAY && (ce.leftOn === null || ce.leftOn >= DAY),
    );
    const r = await inRollback(ctx("owner"), async (tx) => {
      const sheet = await newSheet(tx);
      const byOwner = onDay.find((ce) => ce.studentId !== PLACE.studentId);
      if (byOwner) await tx.execute(resultSql(sheet, byOwner.studentId, "4"));
      await as(tx, ctx("teacher"));
      await tx.execute(resultSql(sheet, PLACE.studentId, "9.25"));
      const list = await rows<SheetRow>(tx, sql`select * from app_class_assessment_sheet(${sheet})`);
      return { list, byOwner: byOwner?.studentId };
    });
    const ids = new Set(onDay.map((ce) => ce.studentId));
    expect(new Set(r.list.map((x) => x.student_id))).toEqual(ids);
    expect(r.list.every((x) => x.on_roster && x.full_name && x.student_code)).toBe(true);
    expect(r.list.find((x) => x.student_id === PLACE.studentId)).toMatchObject({ score: "9.25", entered_by_me: true, can_write: true });
    if (r.byOwner) {
      expect(r.list.find((x) => x.student_id === r.byOwner)).toMatchObject({ score: "4.00", entered_by_me: false, can_write: false });
    }
    expect(r.list.filter((x) => x.assessment_id === null).every((x) => x.can_write)).toBe(true);
  });
});

describe("portal results: app_portal_student_assessments (#174 read path)", () => {
  it("a family reads its own child's class test results, never a placement or another child's; staff cannot call it", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const course = A.records.courses.find((c) => c.branchIds.includes(B1))!;
      const cls = (
        await one<{ id: string }>(
          tx,
          sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
              values (${A.id}, ${B1}, ${course.id}, ${`CA-${tag}`}, ${`Lớp CA ${tag} (Mẫu)`}, '2020-01-01', 12, 'open') returning id`,
        )
      ).id;
      const student = async (name: string) =>
        (
          await one<{ id: string }>(
            tx,
            sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
                values (${A.id}, ${B1}, ${`CA-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name}, (current_date - interval '10 years')::date) returning id`,
          )
        ).id;
      const child = await student("Con Nhà Kiểm Tra (Mẫu)");
      const otherChild = await student("Con Nhà Khác (Mẫu)");
      for (const s of [child, otherChild]) {
        const e = await one<{ id: string }>(
          tx,
          sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B1}, ${s}, ${course.id}, '2020-01-01') returning id`,
        );
        await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
                             values (${A.id}, ${B1}, ${cls}, ${e.id}, ${s}, '2020-01-01')`);
      }
      const phone = `0109${String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0")}`;
      const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Kết Quả (Mẫu)', ${phone}) returning id`);
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${child}, ${g.id}, 'mother')`);
      const acc = await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${phone}) returning id`);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc.id}, ${child})`);
      const sheet = (
        await one<{ id: string }>(
          tx,
          sql`insert into class_assessment (tenant_id, branch_id, class_id, kind, assessed_on, max_score, scale)
              values (${A.id}, ${B1}, ${cls}, 'end_of_course', '2020-03-01', 10, 'Thang điểm 10 (mẫu)') returning id`,
        )
      ).id;
      await tx.execute(resultSql(sheet, child, "8.75"));
      await tx.execute(resultSql(sheet, otherChild, "3"));
      await tx.execute(sql`insert into assessment (tenant_id, branch_id, student_id, kind, assessed_on, level, teacher_comment)
                           values (${A.id}, ${B1}, ${child}, 'placement', '2019-12-01', 'A1', 'Ghi chú tư vấn nội bộ (mẫu)')`);
      const out: Record<string, unknown> = {};
      out.staff = await attempt(tx, sql`select * from app_portal_student_assessments(${acc.id}, ${child})`);
      await as(tx, anonymousContext(A.id));
      out.own = await rows(tx, sql`select kind, assessed_on::text as day, class_code, score::text, max_score::text, scale, level, teacher_comment
                                    from app_portal_student_assessments(${acc.id}, ${child})`);
      out.otherFamily = (await rows(tx, sql`select * from app_portal_student_assessments(${acc.id}, ${otherChild})`)).length;
      out.directRead = await count(tx, "assessment", sql`student_id = ${child}`);
      await as(tx, anonymousContext(B.id));
      out.otherTenant = (await rows(tx, sql`select * from app_portal_student_assessments(${acc.id}, ${child})`)).length;
      out.code = `CA-${tag}`;
      return out;
    });
    expect(r).toEqual({
      staff: "42501",
      own: [
        {
          kind: "end_of_course",
          day: "2020-03-01",
          class_code: r.code,
          score: "8.75",
          max_score: "10.00",
          scale: "Thang điểm 10 (mẫu)",
          level: "B1",
          teacher_comment: "Tiến bộ tốt (mẫu)",
        },
      ],
      otherFamily: 0,
      directRead: 0,
      otherTenant: 0,
      code: r.code,
    });
  });
});

describe("rollback of 0116 (drizzle/down/0116_class_assessments.sql)", () => {
  class Done extends Error {}
  it("refuses while class_assessment.* entries exist; keeps results unlinked; restores 0063's policy; the up file restores all", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ table: boolean; column: boolean; readers: number; policies: number; selectRoles: string; action: boolean; older: boolean }[]>`
          select to_regclass('public.class_assessment') is not null as table,
                 exists (select 1 from information_schema.columns
                          where table_name = 'assessment' and column_name = 'class_assessment_id') as column,
                 (select count(*)::int from pg_proc
                   where proname in ('app_class_assessment_sheet', 'app_portal_student_assessments',
                                     'app_can_read_class_assessment', 'app_can_write_class_assessment',
                                     'app_can_change_class_assessment', 'class_assessment_stamp')) as readers,
                 (select count(*)::int from pg_policies
                   where tablename = 'assessment' and policyname in ('assessment_owner_select', 'assessment_portal_read')) as policies,
                 (select array_to_string(roles, ',') from pg_policies
                   where tablename = 'assessment' and policyname = 'assessment_select') as "selectRoles",
                 (select pg_get_constraintdef(oid) like '%''class_assessment.results_saved''%'
                    from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''substitute.removed''%'
                    from pg_constraint where conname = 'audit_log_action_check') as older`
      )[0];
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // 0117 (#102) is newer: off first (as ROLLBACK_0116 does); REAPPLY_0116 below re-applies it last.
        await tx.unsafe(ROLLBACK_0117);
        // A sheet with a result (owner role, a staff context so the stamps have a user).
        await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${userId("owner")}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${A.branches.map((b) => b.id).join(",")}, true)`;
        const [{ id: sheet }] = await tx<{ id: string }[]>`
          insert into class_assessment (tenant_id, branch_id, class_id, kind, assessed_on, max_score, scale)
          values (${A.id}, ${TEACHER_CLASS.branchId}, ${TEACHER_CLASS.id}, 'mid_course', ${DAY}::date, 10, 'Thang điểm 10 (mẫu)') returning id`;
        const [{ id: result }] = await tx<{ id: string }[]>`
          insert into assessment (tenant_id, branch_id, student_id, kind, class_id, class_assessment_id, assessed_on, score, max_score, scale)
          values (${A.id}, ${TEACHER_CLASS.branchId}, ${PLACE.studentId}, 'mid_course', ${TEACHER_CLASS.id}, ${sheet}, ${DAY}::date, 7, 10, 'Thang điểm 10 (mẫu)')
          returning id`;
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id)
                 values (${A.id}, 'system', 'class_assessment.created', 'class_assessment', ${sheet}, ${TEACHER_CLASS.branchId})`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0116))
          .then(() => "ran")
          .catch((e: Error) => (/remove them by hand before rolling back 0116/.test(e.message) ? "refused" : e.message));
        await tx.unsafe(CLEAR_0116);
        await dropAuditRowsOutside(tx, DOWN_0116);
        await tx.unsafe(DOWN_0116);
        const down = await state(tx);
        await tx`alter table assessment no force row level security`;
        const [kept] = await tx<{ score: string; scale: string }[]>`select score::text as score, scale from assessment where id = ${result}`;
        await tx`alter table assessment force row level security`;
        await tx.unsafe(REAPPLY_0116);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0116);
        await tx.unsafe(REAPPLY_0116);
        out = { before, refused, down, kept, up, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { table: true, column: true, readers: 6, policies: 2, selectRoles: "iem_app", action: true, older: true };
    const off = { table: false, column: false, readers: 0, policies: 0, selectRoles: "public", action: false, older: true };
    expect(out).toEqual({ before: on, refused: "refused", down: off, kept: { score: "7.00", scale: "Thang điểm 10 (mẫu)" }, up: on, last: on });
    // 0116 sits after 0115 (#106): ROLLBACK_0115 rolls it back first and REAPPLY_0115 re-applies it
    // last; older chains (ROLLBACK_0114, ...) go through 0115's.
    expect(ROLLBACK_0115.startsWith(`${ROLLBACK_0116}\n`)).toBe(true);
    expect(REAPPLY_0115.endsWith(`\n${REAPPLY_0116}`)).toBe(true);
    // 0117 (#102) sits after 0116: ROLLBACK_0116 rolls it back first and REAPPLY_0116 re-applies it last.
    expect(ROLLBACK_0116.startsWith(`${ROLLBACK_0117}\n`)).toBe(true);
    expect(REAPPLY_0116.endsWith(`\n${REAPPLY_0117}`)).toBe(true);
  });
});
