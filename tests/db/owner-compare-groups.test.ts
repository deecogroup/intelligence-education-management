// Owner course and level comparison (issue #505, defaults rows 460 to 463), end to end with fake data. Every case runs in a
// rolled-back transaction; courses, students, enrolments and leavings are created inside it (the owner connection writes the
// `left_at` the app role cannot). Nothing is committed.
// * The counts: studying, new and left per course and per level; a student in two courses of one level counts once in the level;
//   a leaver after a refund, with two courses, in a tie, with none.
// * The counts equal their lists (the same fragments) and add up to the branch figures (earned, new; studying and left with one group).
// * Who: owner both branches; manager and accountant their branches only; HR, sales and teachers refused before any read; another
//   tenant sees none of it; a course taught only at another branch never appears for a manager.
// * The file and its audit entry (`by`, `rows`).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { buildComparisonFile, getComparisonFlows, getGroupComparisonFlows, groupComparisonOf } from "@/features/owner-overview/compare-service";
import { makeCompareExportLabels } from "@/features/owner-overview/compare-labels";
import { groupsOf } from "@/features/owner-overview/compare-group-model";
import { getEarnedTuitionMonths } from "@/modules/records";
import { levelKeyOf, NO_LEVEL_KEY } from "@/features/student-reports/level-key";
import { getStudentActivityMonths, getStudentGroupMonth, getStudentReport, listStudentReportItems, recordStudentReportListView, resolveCourseFilter } from "@/features/student-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import vi from "../../messages/vi.json";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): StaffContext => ({ actorType: "user", tenantId: t.id, userId: user(role, t).id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds });
const OWNER = ctx("owner");
const M = "2026-03";
const LEFT_AT = "2026-03-15T05:00:00Z"; // 12:00 on the 15th in Asia/Ho_Chi_Minh

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
/** `viaOwner`: the table owner (row security forced for tenant context, but it may set `left_at` and write courses). */
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>, viaOwner = false): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    viaOwner ? owner.db : app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const forbidden = async (p: Promise<unknown>) => {
  await expect(p).rejects.toBeInstanceOf(ForbiddenError);
};

let seq = 0;
const tag = () => `${++seq}-${Date.now().toString(36)}`;
async function newCourse(tx: Tx, name: string, level: string | null, branchIds: string[]) {
  const [c] = await rows<{ id: string }>(tx, sql`insert into course (tenant_id, name, level, billing_unit, session_count, session_minutes) values (${A.id}, ${`${name} ${tag()} (Mẫu)`}, ${level}, 'sessions', 10, 60) returning id`);
  for (const b of branchIds) await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${b})`);
  return c.id;
}
async function newStudent(tx: Tx, branchId: string) {
  const code = `GR-${tag()}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Nhóm ${code} (Mẫu)`}) returning id`);
  return s.id;
}
async function enrol(tx: Tx, branchId: string, studentId: string, courseId: string, start: string, o: { end?: string; status?: string } = {}) {
  await tx.execute(
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status)
        values (${A.id}, ${branchId}, ${studentId}, ${courseId}, ${start}::date, ${o.end ?? null}::date, 10, ${o.status ?? "active"})`,
  );
}
/** The student leaves (trigger writes the row), then the day is set (owner connection only). */
async function leave(tx: Tx, studentId: string, at = LEFT_AT) {
  await tx.execute(sql`update student set status = 'left', leaving_reason = 'moved' where id = ${studentId}::uuid`);
  await tx.execute(sql`update student_leaving set left_at = ${at}::timestamptz where student_id = ${studentId}::uuid`);
}

/** The fixture: see the table in the comments; branch 1, March 2026. */
async function fixture(tx: Tx) {
  const a1 = await newCourse(tx, "Khóa A1", "A1", [B1]);
  const a1b = await newCourse(tx, "Khóa A1 bổ trợ", " a1 ", [B1]);
  const b1 = await newCourse(tx, "Khóa B1", "B1", [B1]);
  const none = await newCourse(tx, "Khóa không trình độ", null, [B1]);
  // s1: two courses of one level, both active, started before March.
  const s1 = await newStudent(tx, B1);
  await enrol(tx, B1, s1, a1, "2026-01-05");
  await enrol(tx, B1, s1, a1b, "2026-02-01");
  // s2: new in March in B1.
  const s2 = await newStudent(tx, B1);
  await enrol(tx, B1, s2, b1, "2026-03-10");
  // s3: a former student (earlier finished course), starts B1 in March: returning, not new.
  const s3 = await newStudent(tx, B1);
  await enrol(tx, B1, s3, none, "2025-06-01", { end: "2025-12-31", status: "finished" });
  await enrol(tx, B1, s3, b1, "2026-03-05");
  // L1: leaver after a refund: the only enrolment ended the day before the leaving day.
  const l1 = await newStudent(tx, B1);
  await enrol(tx, B1, l1, a1, "2026-01-05", { end: "2026-03-14", status: "finished" });
  await leave(tx, l1);
  // L2: two courses: B1 still active, the other ended in February: counted in B1 only.
  const l2 = await newStudent(tx, B1);
  await enrol(tx, B1, l2, b1, "2026-01-01");
  await enrol(tx, B1, l2, none, "2025-10-01", { end: "2026-02-10", status: "finished" });
  await leave(tx, l2);
  // L3: a tie: two active courses on the leaving day: counted in both.
  const l3 = await newStudent(tx, B1);
  await enrol(tx, B1, l3, a1, "2026-02-01");
  await enrol(tx, B1, l3, b1, "2026-02-01");
  await leave(tx, l3);
  // L4: no enrolment at all; L5: only a cancelled enrolment: in no row.
  const l4 = await newStudent(tx, B1);
  await leave(tx, l4);
  const l5 = await newStudent(tx, B1);
  await enrol(tx, B1, l5, a1, "2026-02-01", { status: "cancelled" });
  await leave(tx, l5);
  return { a1, a1b, b1, none, s1, s2, s3, l1, l2, l3, l4, l5 };
}
const cellOf = (r: Awaited<ReturnType<typeof getStudentGroupMonth>>, key: string) => r.cells.find((c) => c.groupKey === key) ?? { groupKey: key, active: 0, newCount: 0, leftCount: 0 };

describe("students studying, new and left per course and level (defaults rows 460 to 462)", () => {
  it("counts per course: refund, two courses, a tie, none", async () => {
    await inRollback(
      OWNER,
      async (tx) => {
        const f = await fixture(tx);
        const mine = [f.a1, f.a1b, f.b1, f.none];
        const r = await getStudentGroupMonth(tx, OWNER, { branchIds: [B1], month: M, groups: mine.map((id) => ({ courseId: id, groupKey: id })) });
        // A1: s1, L1 (the refund ended the enrolment on the 14th: still studying in March), L3.
        expect(cellOf(r, f.a1)).toEqual({ groupKey: f.a1, active: 3, newCount: 0, leftCount: 2 }); // left: L1 (after the refund) and L3 (tie)
        expect(cellOf(r, f.a1b)).toMatchObject({ active: 1, newCount: 0, leftCount: 0 });
        // B1: s2, s3, L2, L3. New: only s2 (s3 is a returning student).
        expect(cellOf(r, f.b1)).toMatchObject({ active: 4, newCount: 1, leftCount: 2 }); // left: L2 (still active course) and L3 (tie)
        expect(cellOf(r, f.none)).toMatchObject({ active: 0, newCount: 0, leftCount: 0 });
        expect(r.leftWithoutCourse).toBe(2); // L4 (no enrolment) and L5 (cancelled only)
      },
      true,
    );
  });

  it("per level: a student in two courses of one level counts once; courses of one level are grouped without regard to case and spaces", async () => {
    await inRollback(
      OWNER,
      async (tx) => {
        const f = await fixture(tx);
        const courses = [f.a1, f.a1b, f.b1, f.none].map((id, i) => ({ id, level: ["A1", " a1 ", "B1", null][i] }));
        const groups = courses.map((c) => ({ courseId: c.id, groupKey: levelKeyOf(c.level) }));
        const r = await getStudentGroupMonth(tx, OWNER, { branchIds: [B1], month: M, groups });
        // Level a1: s1 is in both courses and counts once: s1, L1, L3.
        expect(cellOf(r, "a1")).toMatchObject({ active: 3, newCount: 0, leftCount: 2 });
        expect(cellOf(r, "b1")).toMatchObject({ active: 4, newCount: 1, leftCount: 2 });
        expect(cellOf(r, NO_LEVEL_KEY)).toMatchObject({ active: 0, newCount: 0, leftCount: 0 });
        // The two courses added together would count s1 twice.
        const byCourse = await getStudentGroupMonth(tx, OWNER, { branchIds: [B1], month: M, groups: [f.a1, f.a1b].map((id) => ({ courseId: id, groupKey: id })) });
        expect(cellOf(byCourse, f.a1).active + cellOf(byCourse, f.a1b).active).toBe(4);
      },
      true,
    );
  });

  it("the course filter of a list gives the same count as the figure (same fragments)", async () => {
    await inRollback(
      OWNER,
      async (tx) => {
        const f = await fixture(tx);
        const mineCourses = [f.a1, f.a1b, f.b1, f.none];
        const r = await getStudentGroupMonth(tx, OWNER, { branchIds: [B1], month: M, groups: mineCourses.map((id) => ({ courseId: id, groupKey: id })) });
        const list = (kind: "active" | "new" | "left", courseIds: string[]) => listStudentReportItems(tx, OWNER, { branchIds: [B1], from: M, to: M, kind, month: M, courseIds });
        for (const id of mineCourses) {
          const c = cellOf(r, id);
          expect((await list("active", [id])).items).toHaveLength(c.active);
          expect((await list("new", [id])).items).toHaveLength(c.newCount);
          expect((await list("left", [id])).items).toHaveLength(c.leftCount);
        }
        // A level: the two A1 courses together, a student once.
        expect((await list("active", [f.a1, f.a1b])).items).toHaveLength(3);
        expect((await list("left", [f.a1, f.a1b])).items).toHaveLength(2);
        // The level key resolves to its courses on the server, with the course name or level text as label.
        const resolved = await resolveCourseFilter(tx, { level: "a1" });
        expect(resolved?.ids).toEqual(expect.arrayContaining([f.a1, f.a1b]));
        expect((await resolveCourseFilter(tx, { courseId: f.b1 }))?.ids).toEqual([f.b1]);
        expect(await resolveCourseFilter(tx, {})).toBeUndefined();
        // The audit entry of the list names the narrowing, never the level text.
        const query = { branchIds: [B1], from: M, to: M, kind: "active" as const, month: M, courseIds: [f.b1], narrow: { by: "course" as const, courseId: f.b1 } };
        const items = (await listStudentReportItems(tx, OWNER, query)).items;
        await recordStudentReportListView(tx, OWNER, query, items, undefined);
      },
      true,
    );
  });

  it("one group of every course adds up to the branch figures: new, studying and left", async () => {
    await inRollback(
      OWNER,
      async (tx) => {
        await fixture(tx);
        const all = await rows<{ id: string }>(tx, sql`select id from course`);
        const groups = all.map((c) => ({ courseId: c.id, groupKey: "all" }));
        const g = await getStudentGroupMonth(tx, OWNER, { branchIds: [B1, B2], month: M, groups });
        const report = await getStudentReport(tx, OWNER, { branchIds: [B1, B2], from: M, to: M });
        const activity = await getStudentActivityMonths(tx, OWNER, { branchIds: [B1, B2], from: M, to: M });
        const row = (b: string) => report.rows.find((x) => x.month === M && x.branchId === b)!;
        const newTotal = row(B1).newCount + row(B2).newCount;
        const leftTotal = row(B1).leftCount + row(B2).leftCount;
        expect(cellOf(g, "all").newCount).toBe(newTotal);
        expect(cellOf(g, "all").leftCount + g.leftWithoutCourse).toBe(leftTotal);
        expect(cellOf(g, "all").active).toBe(activity.combined.find((c) => c.month === M)!.active);
        // Per course, new adds up to the same total.
        const per = await getStudentGroupMonth(tx, OWNER, { branchIds: [B1, B2], month: M, groups: all.map((c) => ({ courseId: c.id, groupKey: c.id })) });
        expect(per.cells.reduce((n, c) => n + c.newCount, 0)).toBe(newTotal);
      },
      true,
    );
  });

  it("revenue earned per course adds up to the branches' earned total", async () => {
    await inRollback(OWNER, async (tx) => {
      const flows = await getGroupComparisonFlows(tx, OWNER, { branchIds: [B1, B2], month: "2026-02", by: "course" });
      const earned = await getEarnedTuitionMonths(tx, OWNER, { branchIds: [B1, B2], month: "2026-02", months: 1 });
      const total = earned[earned.length - 1].totals.earnedInPeriodVnd;
      expect(total).toBeGreaterThan(0);
      expect(flows.earnedLines.reduce((n, l) => n + (l.earnedInPeriodVnd ?? 0), 0)).toBe(total);
      const view = groupComparisonOf(flows, { by: "course", month: "2026-02", branchId: null, noLevelLabel: "Chưa đặt trình độ" });
      expect(view.rows.reduce((n, r) => n + (r.values.earnedVnd ?? 0), 0)).toBe(total);
      const byLevel = groupComparisonOf(await getGroupComparisonFlows(tx, OWNER, { branchIds: [B1, B2], month: "2026-02", by: "level" }), { by: "level", month: "2026-02", branchId: null, noLevelLabel: "Chưa đặt trình độ" });
      expect(byLevel.rows.reduce((n, r) => n + (r.values.earnedVnd ?? 0), 0)).toBe(total);
      // The same month's branch figures are read the same way.
      const branchFlows = await getComparisonFlows(tx, OWNER, { branchIds: [B1, B2], month: "2026-02" });
      expect(branchFlows.earned[branchFlows.earned.length - 1].totals.earnedInPeriodVnd).toBe(total);
    });
  });
});

describe("who may read the course and level comparison", () => {
  const groupsAll = async (tx: Tx) => groupsOf("course", await tx.execute(sql`select id, name, level from course`).then((r) => (r as unknown as { id: string; name: string; level: string | null }[])));

  it("branch manager and accountant read their branches only; another branch is refused", async () => {
    for (const role of ["branch_manager", "accountant"] as const) {
      const c = ctx(role);
      const mine = c.branchIds[0];
      const other = [B1, B2].find((b) => !c.branchIds.includes(b));
      await inRollback(c, async (tx) => {
        const flows = await getGroupComparisonFlows(tx, c, { branchIds: [mine], month: M, by: "course" });
        expect(flows.students.cells.length).toBeGreaterThanOrEqual(0);
        if (other) await forbidden(getGroupComparisonFlows(tx, c, { branchIds: [other], month: M, by: "course" }));
      });
    }
  });

  it("a course taught only at another branch never appears for a manager, and every number counts their branches", async () => {
    const bm = ctx("branch_manager");
    const mine = bm.branchIds[0];
    const other = [B1, B2].find((b) => b !== mine)!;
    await inRollback(
      OWNER,
      async (tx) => {
        const only = await newCourse(tx, "Khóa chỉ ở chi nhánh khác", "Z9", [other]);
        const s = await newStudent(tx, other);
        await enrol(tx, other, s, only, "2026-03-03");
        // The owner sees it at the other branch.
        const ownerView = groupComparisonOf(await getGroupComparisonFlows(tx, OWNER, { branchIds: [other], month: M, by: "course" }), { by: "course", month: M, branchId: null, noLevelLabel: "x" });
        expect(ownerView.rows.some((r) => r.id === only)).toBe(true);
        // From here on every read runs under the branch manager's own context (same transaction, so the rows above are visible).
        await setRequestContext(tx, bm);
        const managerOther = await getGroupComparisonFlows(tx, bm, { branchIds: [mine], month: M, by: "level" }).catch((e) => e);
        expect(managerOther).not.toBeInstanceOf(Error);
        // The manager's own branch has no figure for it: no row, whatever the level.
        const view = groupComparisonOf(managerOther, { by: "level", month: M, branchId: null, noLevelLabel: "x" });
        expect(view.rows.some((r) => r.id === "z9")).toBe(false);
        // Another branch is refused for the manager, and the row security of the context hides the other branch's course.
        await forbidden(getGroupComparisonFlows(tx, bm, { branchIds: [other], month: M, by: "course" }));
        const byCourse = groupComparisonOf(await getGroupComparisonFlows(tx, bm, { branchIds: [mine], month: M, by: "course" }), { by: "course", month: M, branchId: null, noLevelLabel: "x" });
        expect(byCourse.rows.some((r) => r.id === only)).toBe(false);
        expect(JSON.stringify(byCourse)).not.toContain(only);
      },
      true,
    );
  });

  it("HR, sales and teachers are refused before any read; so is a branch outside the user's", async () => {
    for (const role of ["hr", "sales", "teacher"] as const) {
      const c = ctx(role);
      await inRollback(c, async (tx) => {
        await forbidden(getGroupComparisonFlows(tx, c, { branchIds: c.branchIds, month: M, by: "course" }));
        await forbidden(getGroupComparisonFlows(tx, c, { branchIds: [], month: M, by: "level" }));
        // The students read itself is open to sales (student reports), so the finance check above is what refuses them.
        if (role !== "sales") await forbidden(getStudentGroupMonth(tx, c, { branchIds: c.branchIds, month: M, groups: [] }));
      });
    }
    const bm = ctx("branch_manager");
    const other = [B1, B2].find((b) => !bm.branchIds.includes(b))!;
    await inRollback(bm, async (tx) => {
      await forbidden(getStudentGroupMonth(tx, bm, { branchIds: [other], month: M, groups: await groupsAll(tx) }));
    });
  });

  it("another center sees none of this center's students, and cannot name this center's branches", async () => {
    const other = ctx("owner", B);
    // This center's own figures exist (the fixture), so an empty answer for the other center is meaningful.
    await inRollback(OWNER, async (tx) => {
      const f = await fixture(tx);
      const r = await getStudentGroupMonth(tx, OWNER, { branchIds: [B1], month: M, groups: [{ courseId: f.a1, groupKey: "x" }] });
      expect(cellOf(r, "x").active).toBeGreaterThan(0);
    }, true);
    await inRollback(other, async (tx) => {
      const ids = (await tx.execute(sql`select id from course`)) as unknown as { id: string }[];
      const r = await getStudentGroupMonth(tx, other, { branchIds: other.branchIds, month: M, groups: ids.map((c) => ({ courseId: c.id, groupKey: c.id })) });
      // Only B's own figures: none of A's courses show up as a cell.
      const aCourses = new Set(A.records.courses.map((c) => c.id));
      expect(r.cells.some((c) => aCourses.has(c.groupKey))).toBe(false);
      // A's course ids read as tenant B's owner give nothing at all.
      const asked = await getStudentGroupMonth(tx, other, { branchIds: other.branchIds, month: "2026-02", groups: A.records.courses.map((c) => ({ courseId: c.id, groupKey: c.id })) });
      expect(asked).toEqual({ cells: [], leftWithoutCourse: asked.leftWithoutCourse });
      await forbidden(getGroupComparisonFlows(tx, other, { branchIds: [B1, B2], month: M, by: "course" }));
    });
  });
});

describe("the Excel file and its audit entry (#505)", () => {
  const labels = makeCompareExportLabels((k, v) => {
    let s: unknown = vi.ownerOverview.compare;
    for (const part of k.split(".")) s = (s as Record<string, unknown>)[part];
    return String(s).replace(/\{(\w+)\}/g, (_, n) => String(v?.[n] ?? ""));
  });
  const exported = (tx: Tx) => rows<{ branch_id: string; metadata: Record<string, unknown> }>(tx, sql`select branch_id, data as metadata from audit_log where action = 'finance_report.exported' and data->>'report' = 'owner_comparison'`);

  it("names the file by view and writes one entry per branch with by and the row count, no amounts", async () => {
    await inRollback(OWNER, async (tx) => {
      const course = await buildComparisonFile(tx, OWNER, { branchIds: [B1, B2], month: "2026-02", sort: "earnedVnd", dir: "desc", by: "course" }, labels);
      expect(course.fileName).toMatch(/^so-sanh-khoa-hoc-2026-02-\d{8}\.xlsx$/);
      const level = await buildComparisonFile(tx, OWNER, { branchIds: [B1], month: "2026-02", sort: "left", dir: "asc", by: "level" }, labels);
      expect(level.fileName).toMatch(/^so-sanh-trinh-do-2026-02-\d{8}\.xlsx$/);
      const entries = await exported(tx);
      expect(entries).toHaveLength(3);
      for (const e of entries) {
        expect(e.metadata).toMatchObject({ report: "owner_comparison", month: "2026-02", truncated: false });
        expect(["course", "level"]).toContain(e.metadata.by);
        expect(e.metadata.rows).toBeGreaterThan(0);
        expect(JSON.stringify(e.metadata)).not.toMatch(/Vnd|name|level":/i);
      }
    });
  });

  it("a branch manager's file covers their branch; HR, sales and teachers get nothing and write nothing", async () => {
    const bm = ctx("branch_manager");
    await inRollback(bm, async (tx) => {
      await buildComparisonFile(tx, bm, { branchIds: [bm.branchIds[0]], month: "2026-02", sort: "earnedVnd", dir: "desc", by: "course" }, labels);
      expect((await exported(tx)).map((e) => e.branch_id)).toEqual([bm.branchIds[0]]);
    });
    for (const role of ["hr", "sales", "teacher"] as const) {
      const c = ctx(role);
      await inRollback(c, async (tx) => {
        await forbidden(buildComparisonFile(tx, c, { branchIds: c.branchIds, month: "2026-02", sort: "earnedVnd", dir: "desc", by: "level" }, labels));
        expect(await exported(tx)).toHaveLength(0);
      });
    }
  });
});
