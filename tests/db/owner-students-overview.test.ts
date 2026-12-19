// Owner business performance, students and growth section (issue #157), end to end as the APP role (or the table owner for
// fixtures that need a stamped date) with fake data. Every case runs in a rolled-back transaction; nothing is committed.
// * Active students (defaults row 379): the overlap edges, cancelled, an open enrolment, a paused student, left before the month,
//   returned during it, a student at two branches once in the combined count.
// * Length of stay (row 381): a returned student's stay counts from the first course since coming back; no course = no stay.
// * Renewal outcomes (row 380): the cohort is the month of the end date, or of `due_on` with no end date; closed excluded;
//   renewed after the month counts; one student with two courses ending is counted once.
// * Leads by source (row 382): the local month of creation (23:30 on a month end), only the center's own rows.
// * The overview's figures equal the Reports > Students figures; the three list filters (kind=active, ended=, created=).
// * Who: owner both branches; branch manager and accountant of A get A only and ForbiddenError for B; HR, sales and
//   teachers are refused before any query; another center's data never appears.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { listLeads } from "@/features/leads/service";
import { getLeadSourceMonths } from "@/features/leads/source-months";
import { getRenewalOutcomeMonths } from "@/features/renewals/outcomes";
import { listRenewals } from "@/features/renewals/service";
import { getOverviewGrowth, getOverviewStudents } from "@/features/owner-overview/students-service";
import { buildStudentsOverview } from "@/features/owner-overview/students-model";
import { getStudentActivityMonths, getStudentReport, listStudentReportItems, type StudentReportLeaverItem } from "@/features/student-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const OWNER = ctx("owner");
const M = "2026-02";
const RANGE = { from: "2026-01", to: "2026-03" };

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
/** The app role by default; `viaOwner` builds fixtures the app role cannot (dated leavings, renewals), still under the context's row security. */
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

let seq = 0;
async function newStudent(tx: Tx, branchId: string, tenant = A) {
  const code = `OS-${++seq}-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${tenant.id}, ${branchId}, ${code}, ${`Học Viên Tổng Quan ${code} (Mẫu)`}) returning id`);
  return s.id;
}
async function enrol(tx: Tx, branchId: string, start: string, o: { studentId?: string; end?: string | null; status?: string } = {}) {
  const studentId = o.studentId ?? (await newStudent(tx, branchId));
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status)
        values (${A.id}, ${branchId}, ${studentId}, ${STARTERS.id}, ${start}::date, ${o.end ?? null}::date, 10, ${o.status ?? "active"}) returning id`,
  );
  return { studentId, enrolmentId: e.id };
}
const setStatus = (tx: Tx, studentId: string, status: string, reason: string | null) => tx.execute(sql`update student set status = ${status}, leaving_reason = ${reason} where id = ${studentId}::uuid`);
const activity = (tx: Tx, c: StaffContext, branchIds: string[]) => getStudentActivityMonths(tx, c, { branchIds, ...RANGE });
const activeOf = (r: Awaited<ReturnType<typeof activity>>, branchId: string, month = M) => r.cells.find((x) => x.month === month && x.branchId === branchId)?.active ?? 0;
const combinedOf = (r: Awaited<ReturnType<typeof activity>>, month = M) => r.combined.find((x) => x.month === month)?.active ?? 0;
const forbidden = async (p: Promise<unknown>) => {
  await expect(p).rejects.toBeInstanceOf(ForbiddenError);
};

describe("active students (defaults row 379)", () => {
  it("counts the overlap edges, an open enrolment and a paused student; leaves out cancelled, finished-without-end and later starts", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await activity(tx, OWNER, [B1]);
      await enrol(tx, B1, "2026-02-28"); // starts on the last day: counts
      await enrol(tx, B1, "2026-03-01"); // starts the next month: no
      await enrol(tx, B1, "2026-01-10", { end: "2026-02-01" }); // ends on the first day: counts
      await enrol(tx, B1, "2026-01-10", { end: "2026-01-31" }); // ended before the month: no
      await enrol(tx, B1, "2026-01-01"); // no end date, still active: counts
      await enrol(tx, B1, "2026-01-01", { status: "finished" }); // no end date and finished: no
      await enrol(tx, B1, "2026-02-10", { status: "cancelled" }); // cancelled: no
      const paused = await enrol(tx, B1, "2026-01-15", { end: "2026-06-30" });
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason, created_by) values (${A.id}, ${B1}, ${paused.enrolmentId}, '2026-02-05', '2026-02-20', 'Gia đình đi xa (mẫu)', ${user("owner").id})`);
      const after = await activity(tx, OWNER, [B1]);
      expect(activeOf(after, B1) - activeOf(before, B1)).toBe(4);
    }, true);
  });

  it("a student who left before the month does not count, one who left in it does, and one who came back during it does", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await activity(tx, OWNER, [B1]);
      const gone = await enrol(tx, B1, "2026-01-05");
      await setStatus(tx, gone.studentId, "left", "price");
      await tx.execute(sql`update student_leaving set left_at = '2026-01-20T05:00:00Z'::timestamptz where student_id = ${gone.studentId}::uuid`);
      const leaves = await enrol(tx, B1, "2026-01-05");
      await setStatus(tx, leaves.studentId, "left", "moved");
      await tx.execute(sql`update student_leaving set left_at = '2026-02-10T05:00:00Z'::timestamptz where student_id = ${leaves.studentId}::uuid`);
      const back = await enrol(tx, B1, "2026-01-05");
      await setStatus(tx, back.studentId, "left", "schedule");
      await setStatus(tx, back.studentId, "enrolled", null);
      await tx.execute(sql`update student_leaving set left_at = '2026-01-20T05:00:00Z'::timestamptz, returned_at = '2026-02-12T05:00:00Z'::timestamptz where student_id = ${back.studentId}::uuid`);
      const after = await activity(tx, OWNER, [B1]);
      // January: all three were studying at some time; February: the one who left in January is out.
      expect(activeOf(after, B1, "2026-01") - activeOf(before, B1, "2026-01")).toBe(3);
      expect(activeOf(after, B1) - activeOf(before, B1)).toBe(2);
      // March: the one who left in February is out too, the returned one is in.
      expect(activeOf(after, B1, "2026-03") - activeOf(before, B1, "2026-03")).toBe(1);
    }, true);
  });

  it("a student at two branches counts at each branch and once in the combined total", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await activity(tx, OWNER, [B1, B2]);
      const first = await enrol(tx, B1, "2026-02-03");
      // The student moves to branch 2 while the course at branch 1 is still running.
      await tx.execute(sql`select set_config('app.student_branch_move', ${first.studentId}, true)`);
      await tx.execute(sql`update student set branch_id = ${B2} where id = ${first.studentId}::uuid`);
      await enrol(tx, B2, "2026-02-04", { studentId: first.studentId });
      await enrol(tx, B2, "2026-02-04");
      const after = await activity(tx, OWNER, [B1, B2]);
      expect(activeOf(after, B1) - activeOf(before, B1)).toBe(1);
      expect(activeOf(after, B2) - activeOf(before, B2)).toBe(2);
      expect(combinedOf(after) - combinedOf(before)).toBe(2);
    }, true);
  });

  it("the active list (kind=active) shows the same students, with their courses of the month", async () => {
    await inRollback(OWNER, async (tx) => {
      const s = await enrol(tx, B1, "2026-02-03");
      const r = await activity(tx, OWNER, [B1]);
      const list = await listStudentReportItems(tx, OWNER, { branchIds: [B1], from: M, to: M, kind: "active", month: M }, 1000);
      expect(list.items).toHaveLength(activeOf(r, B1));
      const mine = list.items.find((i) => i.studentId === s.studentId)!;
      expect(mine).toMatchObject({ kind: "active", branchId: B1, month: M });
      expect(mine.kind === "active" && mine.courseNames).toContain(STARTERS.name);
    }, true);
  });
});

describe("length of stay (defaults row 381)", () => {
  it("counts from the first course since the student last came back; a leaver with no course is a leaver without a stay", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await activity(tx, OWNER, [B1]);
      const reportBefore = await getStudentReport(tx, OWNER, { branchIds: [B1], from: "2026-03", to: "2026-03" });
      // Left in January, back in February with a new course from 5 February, left again on 5 March: 28 days.
      const s = await enrol(tx, B1, "2026-01-10");
      await setStatus(tx, s.studentId, "left", "price");
      await setStatus(tx, s.studentId, "enrolled", null);
      await setStatus(tx, s.studentId, "left", "moved");
      await enrol(tx, B1, "2026-02-05", { studentId: s.studentId });
      await tx.execute(sql`update student_leaving set left_at = '2026-01-25T05:00:00Z'::timestamptz, returned_at = '2026-02-02T05:00:00Z'::timestamptz where student_id = ${s.studentId}::uuid and returned_at is not null`);
      await tx.execute(sql`update student_leaving set left_at = '2026-03-05T05:00:00Z'::timestamptz where student_id = ${s.studentId}::uuid and returned_at is null`);
      // A leaver with no course at the branch.
      const none = await newStudent(tx, B1);
      await setStatus(tx, none, "left", null);
      await tx.execute(sql`update student_leaving set left_at = '2026-03-06T05:00:00Z'::timestamptz where student_id = ${none}::uuid`);
      const after = await activity(tx, OWNER, [B1]);
      const reportAfter = await getStudentReport(tx, OWNER, { branchIds: [B1], from: "2026-03", to: "2026-03" });
      const c = (r: typeof after) => r.cells.find((x) => x.month === "2026-03" && x.branchId === B1) ?? { stayLeavers: 0, staySumDays: 0 };
      expect(c(after).stayLeavers - c(before).stayLeavers).toBe(1);
      expect(c(after).staySumDays - c(before).staySumDays).toBe(28);
      expect(reportAfter.total.leftCount - reportBefore.total.leftCount).toBe(2);
      const list = await listStudentReportItems(tx, OWNER, { branchIds: [B1], from: "2026-03", to: "2026-03", kind: "left" });
      const items = list.items as StudentReportLeaverItem[];
      expect(items.find((i) => i.studentId === s.studentId)?.stayDays).toBe(28);
      expect(items.find((i) => i.studentId === none)?.stayDays).toBeNull();
    }, true);
  });
});

describe("renewal outcomes (defaults row 380)", () => {
  // The guard lets a renewal be inserted as due, renewed or closed only; lost and reminded are reached by an update, as in the app.
  async function renewal(tx: Tx, e: { studentId: string; enrolmentId: string }, status: "due" | "reminded" | "lost" | "renewed" | "closed", o: { dueOn?: string; renewedBy?: string } = {}) {
    const insertStatus = status === "lost" || status === "reminded" ? "due" : status;
    await tx.execute(sql`insert into renewal (tenant_id, branch_id, enrolment_id, student_id, due_on, due_reason, status, renewed_enrolment_id)
                         values (${A.id}, ${B1}, ${e.enrolmentId}, ${e.studentId}, ${o.dueOn ?? "2026-02-01"}::date, 'days_before_end', ${insertStatus}, ${o.renewedBy ?? null}::uuid)`);
    if (status === "lost") await tx.execute(sql`update renewal set status = 'lost', lost_reason = 'price', lost_at = now(), lost_by = ${user("owner").id} where enrolment_id = ${e.enrolmentId}::uuid`);
    if (status === "reminded") await tx.execute(sql`update renewal set status = 'reminded', reminders_sent = 1, last_reminded_at = now() where enrolment_id = ${e.enrolmentId}::uuid`);
  }
  const cell = (r: Awaited<ReturnType<typeof getRenewalOutcomeMonths>>, month: string) => r.cells.find((c) => c.month === month && c.branchId === B1) ?? { ended: 0, renewed: 0, lost: 0, open: 0 };

  it("groups by the month of the end date (or due_on without one), excludes closed, counts one student once, and counts a renewal made after the month", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await getRenewalOutcomeMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      const renewedLater = await enrol(tx, B1, "2026-01-12", { end: "2026-02-10" });
      const next = await enrol(tx, B1, "2026-03-15", { studentId: renewedLater.studentId });
      await renewal(tx, renewedLater, "renewed", { renewedBy: next.enrolmentId });
      await renewal(tx, await enrol(tx, B1, "2026-01-12", { end: "2026-02-11" }), "lost");
      await renewal(tx, await enrol(tx, B1, "2026-01-12", { end: "2026-02-12" }), "due");
      await renewal(tx, await enrol(tx, B1, "2026-01-12", { end: "2026-02-13" }), "closed");
      await renewal(tx, await enrol(tx, B1, "2026-01-12", { end: null }), "reminded", { dueOn: "2026-02-20" });
      // One student, two courses ending in February: one renewed, one waiting: counted once, as renewed.
      const two = await enrol(tx, B1, "2026-01-12", { end: "2026-02-14" });
      const two2 = await enrol(tx, B1, "2026-01-12", { end: "2026-02-15", studentId: two.studentId });
      const twoNext = await enrol(tx, B1, "2026-02-25", { studentId: two.studentId });
      await renewal(tx, two, "renewed", { renewedBy: twoNext.enrolmentId });
      await renewal(tx, two2, "due");
      const after = await getRenewalOutcomeMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      const d = (k: "ended" | "renewed" | "lost" | "open") => cell(after, M)[k] - cell(before, M)[k];
      expect([d("ended"), d("renewed"), d("lost"), d("open")]).toEqual([5, 2, 1, 2]);
      // The same months of the renewal list (`ended=`), closed ones never.
      const list = await listRenewals(tx, OWNER, { branchId: B1, status: "all", ended: M, courseId: null, dueFrom: null, dueTo: null });
      expect(list.items.some((i) => i.status === "closed")).toBe(false);
      expect(list.items.filter((i) => i.enrolmentId === renewedLater.enrolmentId)).toHaveLength(1);
      const renewedOnly = await listRenewals(tx, OWNER, { branchId: B1, status: "renewed", ended: M, courseId: null, dueFrom: null, dueTo: null });
      expect(renewedOnly.items.every((i) => i.status === "renewed")).toBe(true);
      expect(renewedOnly.items.length - (await listRenewals(tx, OWNER, { branchId: B1, status: "renewed", ended: "2026-04", courseId: null, dueFrom: null, dueTo: null })).items.length).toBeGreaterThanOrEqual(2);
    }, true);
  });
});

describe("leads by source (defaults row 382)", () => {
  async function lead(tx: Tx, branchId: string, createdAt: string, o: { stage?: string; sourceKey?: string | null } = {}) {
    const studentId = await newStudent(tx, branchId);
    const source = o.sourceKey ? (await rows<{ id: string }>(tx, sql`select id from lead_source where tenant_id = ${A.id} and system_key = ${o.sourceKey}`))[0].id : null;
    // The lead triggers stamp a new lead with now() and its first stage; the table owner, in this rolled-back transaction, switches them off to date a lead.
    await tx.execute(sql`alter table lead disable trigger lead_stamp`);
    await tx.execute(sql`alter table lead disable trigger lead_guard`);
    await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, stage, lead_source_id, lost_reason, created_at, stage_changed_at)
                         values (${A.id}, ${studentId}, ${branchId}, ${o.stage ?? "enquiry"}, ${source}, ${o.stage === "lost" ? "price" : null}, ${createdAt}::timestamptz, ${createdAt}::timestamptz)`);
    return studentId;
  }
  const sum = (r: Awaited<ReturnType<typeof getLeadSourceMonths>>, month: string, f: (c: (typeof r.cells)[number]) => boolean = () => true) => r.cells.filter((c) => c.month === month && f(c)).reduce((a, c) => a + c.leads, 0);

  it("counts by the local month of creation (23:30 on a month end is that month), by source, with enrolled and lost", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await getLeadSourceMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE });
      await lead(tx, B1, "2026-02-28T16:30:00Z", { sourceKey: "facebook" }); // 23:30 on 28 Feb local
      await lead(tx, B1, "2026-02-28T17:00:00Z", { sourceKey: "facebook" }); // 00:00 on 1 Mar local
      await lead(tx, B2, "2026-02-10T03:00:00Z", { sourceKey: "zalo", stage: "enrolled" });
      await lead(tx, B2, "2026-02-11T03:00:00Z", { sourceKey: null, stage: "lost" });
      const after = await getLeadSourceMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE });
      expect(sum(after, "2026-02") - sum(before, "2026-02")).toBe(3);
      expect(sum(after, "2026-03") - sum(before, "2026-03")).toBe(1);
      const z = after.cells.find((c) => c.month === "2026-02" && c.branchId === B2 && c.systemKey === "zalo")!;
      expect(z.enrolled - (before.cells.find((c) => c.month === "2026-02" && c.branchId === B2 && c.systemKey === "zalo")?.enrolled ?? 0)).toBe(1);
      const none = after.cells.find((c) => c.month === "2026-02" && c.branchId === B2 && c.leadSourceId === null)!;
      expect(none.lost - (before.cells.find((c) => c.month === "2026-02" && c.branchId === B2 && c.leadSourceId === null)?.lost ?? 0)).toBe(1);
      // The lead list's `created=` filter agrees with the figure.
      const feb = await listLeads(tx, OWNER, { branchIds: [B1, B2], createdMonth: "2026-02" });
      expect(feb.total).toBe(sum(after, "2026-02"));
      const febEnrolled = await listLeads(tx, OWNER, { branchIds: [B1, B2], createdMonth: "2026-02", stage: "enrolled" });
      expect(febEnrolled.total).toBe(after.cells.filter((c) => c.month === "2026-02").reduce((a, c) => a + c.enrolled, 0));
    }, true);
  });
});

describe("the overview equals the reports it links to", () => {
  it("new, renewal, returning and leavers per branch and month are the Students report's own figures", async () => {
    await inRollback(OWNER, async (tx) => {
      const month = "2026-03";
      const [students, growth] = await Promise.all([getOverviewStudents(tx, OWNER, { branchIds: [B1, B2], month }), getOverviewGrowth(tx, OWNER, { branchIds: [B1, B2], month })]);
      const months = students.report.months;
      expect(months).toHaveLength(13);
      const o = buildStudentsOverview({ month, currentMonth: month, months, branches: [{ id: B1, name: "A" }, { id: B2, name: "B" }], students, growth, earned: [] });
      const direct = await getStudentReport(tx, OWNER, { branchIds: [B1, B2], from: months[0], to: month });
      for (const m of o.months) {
        for (const id of [B1, B2]) {
          const r = direct.rows.find((x) => x.month === m.month && x.branchId === id)!;
          expect([m.byBranch[id].newCount, m.byBranch[id].renewalCount, m.byBranch[id].returningCount, m.byBranch[id].leftCount]).toEqual([r.newCount, r.renewalCount, r.returningCount, r.leftCount]);
        }
        expect(m.total.newCount).toBe(direct.combined.find((x) => x.month === m.month)!.newCount);
      }
      // Sales targets and revenue per branch are the sales dashboard's trend figures, commission left out.
      expect(growth.sales.map((s) => s.branchId).sort()).toEqual([B1, B2].sort());
      expect(growth.sales[0].months).toHaveLength(13);
    });
  });
});

describe("who may read the overview and what stays inside the tenant", () => {
  const q = (branchIds: string[]) => ({ branchIds, month: "2026-03" });
  it("owner reads both branches", async () => {
    await inRollback(OWNER, async (tx) => {
      expect((await getOverviewStudents(tx, OWNER, q([B1, B2]))).report.rows.some((r) => r.branchId === B2)).toBe(true);
      expect((await getOverviewGrowth(tx, OWNER, q([B1, B2]))).sales).toHaveLength(2);
    });
  });

  it("a branch manager and an accountant get their branch only and a ForbiddenError for another", async () => {
    for (const role of ["branch_manager", "accountant"] as const) {
      const c = ctx(role);
      const mine = c.branchIds[0];
      const other = [B1, B2].find((b) => !c.branchIds.includes(b));
      await inRollback(c, async (tx) => {
        const s = await getOverviewStudents(tx, c, q([mine]));
        expect(s.report.rows.every((r) => r.branchId === mine)).toBe(true);
        expect(s.activity.cells.every((x) => x.branchId === mine)).toBe(true);
        expect(s.renewals.every((x) => x.branchId === mine)).toBe(true);
        const g = await getOverviewGrowth(tx, c, q([mine]));
        expect(g.leads.every((x) => x.branchId === mine)).toBe(true);
        expect(g.sales.map((x) => x.branchId)).toEqual([mine]);
        if (other) {
          await forbidden(getOverviewStudents(tx, c, q([other])));
          await forbidden(getOverviewGrowth(tx, c, q([mine, other])));
        }
      });
    }
  });

  it("HR, sales and teachers are refused before any query, even with no branches, and by each new function too", async () => {
    for (const role of ["hr", "sales", "teacher"] as const) {
      const c = ctx(role);
      for (const branchIds of [c.branchIds, []])
        await inRollback(c, async (tx) => {
          await forbidden(getOverviewStudents(tx, c, q(branchIds)));
          await forbidden(getOverviewGrowth(tx, c, q(branchIds)));
          // Sales may read student reports, renewals and leads (no money in them): the page's own finance check is what refuses them.
          if (role !== "sales") {
            await forbidden(getStudentActivityMonths(tx, c, { branchIds, ...RANGE }));
            await forbidden(getRenewalOutcomeMonths(tx, c, { branchIds, ...RANGE }));
          }
          if (role === "teacher" || role === "hr") await forbidden(getLeadSourceMonths(tx, c, { branchIds, ...RANGE }));
        });
    }
  });

  it("another center never appears: the other center's owner is refused this center's branches, and row security hides the rows anyway", async () => {
    const other = ctx("owner", B);
    await inRollback(other, async (tx) => {
      await forbidden(activity(tx, other, [B1, B2]));
      await forbidden(getRenewalOutcomeMonths(tx, other, { branchIds: [B1, B2], ...RANGE }));
      await forbidden(getLeadSourceMonths(tx, other, { branchIds: [B1, B2], ...RANGE }));
      const [e] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment where branch_id = any(array[${B1}, ${B2}]::uuid[])`);
      expect(e.n).toBe(0);
      const [l] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from lead where branch_id = any(array[${B1}, ${B2}]::uuid[])`);
      expect(l.n).toBe(0);
    });
    await inRollback(OWNER, async (tx) => {
      const bIds = B.branches.map((b) => b.id);
      await forbidden(activity(tx, OWNER, bIds));
      await forbidden(getLeadSourceMonths(tx, OWNER, { branchIds: bIds, ...RANGE }));
    });
  });

  it("a branch id that is not the user's is refused, never answered with another branch's rows", async () => {
    await inRollback(OWNER, async (tx) => {
      await forbidden(getRenewalOutcomeMonths(tx, OWNER, { branchIds: [randomUUID()], ...RANGE }));
    });
  });
});
