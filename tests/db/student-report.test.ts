// Reports > Students (issue #169; architecture.md §4 "Migrated: students report and student_leaving")
// end to end as the APP role with fake data. Every case rolls back; nothing is committed.
// * Who: owner, branch manager, accountant and sales of the branch read; HR and teachers are
//   refused before any query (enrolment is readable by them at the database, so this is the only
//   guard); a branch that is not the user's is refused.
// * Definitions: new / renewal / returning, cancelled and the transfer "in" side left out, leavers
//   once per student, branch and month with the last reason, the tenant time zone for month edges.
// * Lists, audit and the file.
import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import type { RequestContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { runRenewalSync } from "@/features/renewals/sync";
import { makeStudentReportExportLabels } from "@/features/student-reports/labels";
import { figureChanges, previousRange } from "@/features/student-reports/model";
import {
  buildStudentReportFile,
  getStudentDashboardExtras,
  getStudentReport,
  listStudentReportItems,
  recordStudentReportListView,
  STUDENT_REPORT_LIST_PAGE_MAX,
  type StudentReportLeaverItem,
} from "@/features/student-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import vi from "../../messages/vi.json";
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
const OTHER_B1 = A.records.courses.find((c) => c.id !== STARTERS.id && c.branchIds.includes(B1))!;
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const FROM = "2026-01";
const TO = "2026-03";

const labels = makeStudentReportExportLabels((key, values) => {
  let v: unknown = vi.studentReport;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>, db: () => Db = () => app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db(),
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

let seq = 0;
async function newStudent(tx: Tx, branchId: string) {
  const code = `SR-${++seq}-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Báo Cáo ${code} (Mẫu)`}) returning id`);
  return { id: s.id, code };
}
async function enrol(tx: Tx, branchId: string, startDate: string, o: { studentId?: string; courseId?: string; status?: string; sessions?: number } = {}) {
  const sid = o.studentId ?? (await newStudent(tx, branchId)).id;
  const courseId = o.courseId ?? STARTERS.id;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id, status)
        values (${A.id}, ${branchId}, ${sid}, ${courseId}, ${startDate}::date, ${o.sessions ?? 10}, ${user("sales").id}, ${o.status ?? "active"}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}), 20000000, ${user("owner").id})`);
  return { enrolmentId: e.id, studentId: sid };
}
const setStatus = (tx: Tx, studentId: string, status: string, reason: string | null) => tx.execute(sql`update student set status = ${status}, leaving_reason = ${reason} where id = ${studentId}::uuid`);

const report = (tx: Tx, c: StaffContext, branchIds: string[], from = FROM, to = TO) => getStudentReport(tx, c, { branchIds, from, to });
const cell = (r: Awaited<ReturnType<typeof report>>, month: string, branchId: string) => r.rows.find((x) => x.month === month && x.branchId === branchId)!;
const forbidden = async (p: Promise<unknown>) => {
  await expect(p).rejects.toBeInstanceOf(ForbiddenError);
};

describe("who may read the report (AC4)", () => {
  it("HR and teachers are refused before any query, with or without branches, on the page, the lists and the file", async () => {
    for (const role of ["hr", "teacher"] as const)
      for (const branchIds of [ctx(role).branchIds.slice(0, 1), []])
        await inRollback(ctx(role), async (tx) => {
          await forbidden(report(tx, ctx(role), branchIds));
          for (const kind of ["new", "renewal", "returning", "left"] as const) await forbidden(listStudentReportItems(tx, ctx(role), { branchIds, from: FROM, to: TO, kind }));
          await forbidden(buildStudentReportFile(tx, ctx(role), { branchIds, from: FROM, to: TO }, labels));
        });
  });
  it("HR and teachers can read enrolments at the database, so the application check is the guard", async () => {
    await inRollback(ctx("hr"), async (tx) => {
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment`);
      expect(n.n).toBeGreaterThan(0);
      const [l] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from student_leaving`);
      expect(l.n).toBe(0);
    });
  });
  it("owner, branch manager, accountant and sales read their branches", async () => {
    for (const role of ["owner", "branch_manager", "accountant", "sales"] as const)
      await inRollback(ctx(role), async (tx) => {
        const c = ctx(role);
        const r = await report(tx, c, c.branchIds);
        expect(r.rows.length).toBe(c.branchIds.length * r.months.length);
      });
  });
  it("a branch that is not the user's is refused", async () => {
    const bm = ctx("branch_manager");
    const other = [B1, B2].find((b) => !bm.branchIds.includes(b))!;
    await inRollback(bm, async (tx) => {
      await forbidden(report(tx, bm, [other]));
      await forbidden(listStudentReportItems(tx, bm, { branchIds: [other], from: FROM, to: TO, kind: "new" }));
    });
  });
  it("another center's owner cannot name this center's branches", async () => {
    const ownerB = ctx("owner", B);
    await inRollback(ownerB, async (tx) => {
      await forbidden(report(tx, ownerB, [B1]));
    });
  });
  it("sales and the accountant see the same figures as the owner for the same branch, with no amount anywhere", async () => {
    const salesBranch = ctx("sales").branchIds[0];
    await inRollback(ctx("owner"), async (tx) => {
      await enrol(tx, salesBranch, "2026-02-10");
      const o = await report(tx, ctx("owner"), [salesBranch]);
      await setRequestContext(tx, ctx("sales"));
      const s = await report(tx, ctx("sales"), [salesBranch]);
      await setRequestContext(tx, ctx("accountant"));
      const a = await report(tx, ctx("accountant"), [salesBranch]);
      expect(s).toEqual(o);
      expect(a).toEqual(o);
      expect(JSON.stringify(o)).not.toMatch(/vnd|amount|agreed|commission/i);
      await setRequestContext(tx, ctx("sales"));
      const list = await listStudentReportItems(tx, ctx("sales"), { branchIds: [salesBranch], from: FROM, to: TO, kind: "new" });
      expect(list.items.length).toBe(o.total.newCount);
      expect(JSON.stringify(list)).not.toMatch(/vnd|amount|agreed|commission/i);
    });
  });
});

describe("enrolment definitions", () => {
  it("counts new, renewal and returning; leaves out cancelled; month by start date", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await report(tx, ctx("owner"), [B1]);
      // Two brand new students in January, one in February, one cancelled (not counted).
      await enrol(tx, B1, "2026-01-05");
      await enrol(tx, B1, "2026-01-31");
      await enrol(tx, B1, "2026-02-01");
      await enrol(tx, B1, "2026-02-10", { status: "cancelled" });
      // A student who studied before and enrols again in March, not as a renewal: returning.
      const s = await newStudent(tx, B1);
      await enrol(tx, B1, "2025-06-01", { studentId: s.id, courseId: OTHER_B1.id });
      await enrol(tx, B1, "2026-03-03", { studentId: s.id, courseId: OTHER_B1.id });
      // A start outside the range is not counted.
      await enrol(tx, B1, "2026-04-01");
      const after = await report(tx, ctx("owner"), [B1]);
      const d = (m: string, k: "newCount" | "renewalCount" | "returningCount") => cell(after, m, B1)[k] - cell(before, m, B1)[k];
      expect(d("2026-01", "newCount")).toBe(2);
      expect(d("2026-02", "newCount")).toBe(1);
      expect(d("2026-03", "returningCount")).toBe(1);
      expect(d("2026-03", "newCount")).toBe(0);
      expect(after.total.newCount - before.total.newCount).toBe(3);
      // New + renewal + returning = enrolments counted (not cancelled, not transfer in).
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment e where e.branch_id = ${B1} and e.status <> 'cancelled' and e.start_date >= '2026-01-01' and e.start_date < '2026-04-01'
        and not exists (select 1 from transfer_amount ta where ta.enrolment_id = e.id and ta.direction = 'in')`);
      expect(after.total.newCount + after.total.renewalCount + after.total.returningCount).toBe(n.n);
    });
  });

  it("the previous period is the same number of months just before, and the change compares the totals (#300)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const prev = previousRange("2026-02", "2026-03");
      expect(prev).toEqual({ from: "2025-12", to: "2026-01" });
      const before = [await report(tx, ctx("owner"), [B1], "2026-02", "2026-03"), await report(tx, ctx("owner"), [B1], prev.from, prev.to)] as const;
      await enrol(tx, B1, "2026-01-10");
      await enrol(tx, B1, "2026-02-10");
      await enrol(tx, B1, "2026-03-10");
      const after = [await report(tx, ctx("owner"), [B1], "2026-02", "2026-03"), await report(tx, ctx("owner"), [B1], prev.from, prev.to)] as const;
      expect(after[0].total.newCount - before[0].total.newCount).toBe(2);
      expect(after[1].total.newCount - before[1].total.newCount).toBe(1);
      const c = figureChanges(after[0].total, after[1].total).new;
      expect(c.change).toBe(after[0].total.newCount - after[1].total.newCount);
    });
  });

  it("an enrolment that renewed a renewal counts as a renewal in its own start month", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold, days_before_end, next_course_id)
                           values (${A.id}, ${B1}, ${STARTERS.id}, 3, null, ${OTHER_B1.id})
                           on conflict (tenant_id, course_id, branch_id) do update set sessions_left_threshold = 3, days_before_end = null, next_course_id = excluded.next_course_id`);
      const before = await report(tx, ctx("owner"), [B1]);
      const first = await enrol(tx, B1, "2026-01-10", { sessions: 3 });
      await setRequestContext(tx, SYSTEM);
      await runRenewalSync(tx);
      await setRequestContext(tx, ctx("owner"));
      await enrol(tx, B1, "2026-03-15", { studentId: first.studentId, courseId: OTHER_B1.id });
      await tx.execute(sql`set constraints enrolment_renewal_match immediate`);
      const [r] = await rows<{ status: string }>(tx, sql`select status from renewal where enrolment_id = ${first.enrolmentId}::uuid`);
      expect(r.status).toBe("renewed");
      const after = await report(tx, ctx("owner"), [B1]);
      expect(cell(after, "2026-01", B1).newCount - cell(before, "2026-01", B1).newCount).toBe(1);
      expect(cell(after, "2026-03", B1).renewalCount - cell(before, "2026-03", B1).renewalCount).toBe(1);
      expect(cell(after, "2026-03", B1).returningCount - cell(before, "2026-03", B1).returningCount).toBe(0);
      const list = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: FROM, to: TO, kind: "renewal", month: "2026-03" });
      expect(list.items.some((i) => i.kind === "renewal" && i.studentId === first.studentId)).toBe(true);
    });
  });

  it("the new side of a branch transfer is not counted as an enrolment", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const e = await enrol(tx, B1, "2026-01-05");
      await tx.execute(sql`select * from app_record_payment(${e.enrolmentId}::uuid, 6000000::bigint, 'cash', '2026-01-12T09:00:00+07:00'::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
      const before = await report(tx, ctx("owner"), [B1, B2]);
      const rawBefore = await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment where branch_id = ${B2} and status <> 'cancelled' and start_date >= '2026-02-01' and start_date < '2026-03-01'`);
      await tx.execute(sql`select * from app_transfer_enrolment(${e.enrolmentId}::uuid, ${STARTERS.id}::uuid, ${B2}::uuid, '2026-02-05'::date,
            '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`);
      const rawAfter = await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment where branch_id = ${B2} and status <> 'cancelled' and start_date >= '2026-02-01' and start_date < '2026-03-01'`);
      expect(rawAfter[0].n - rawBefore[0].n).toBe(1);
      const after = await report(tx, ctx("owner"), [B1, B2]);
      const b2 = (r: typeof after) => cell(r, "2026-02", B2);
      expect(b2(after).newCount + b2(after).renewalCount + b2(after).returningCount).toBe(b2(before).newCount + b2(before).renewalCount + b2(before).returningCount);
      expect(after.total.newCount + after.total.renewalCount + after.total.returningCount).toBe(before.total.newCount + before.total.renewalCount + before.total.returningCount);
    });
  });

  it("scopes by branch: a branch manager's figures are the branch's, combined is the sum, the total is the range", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await enrol(tx, B1, "2026-02-02");
      await enrol(tx, B2, "2026-02-03");
      const both = await report(tx, ctx("owner"), [B1, B2]);
      const one = await report(tx, ctx("owner"), [B1]);
      expect(cell(both, "2026-02", B1)).toEqual(cell(one, "2026-02", B1));
      const feb = both.combined.find((c) => c.month === "2026-02")!;
      expect(feb.newCount).toBe(cell(both, "2026-02", B1).newCount + cell(both, "2026-02", B2).newCount);
      expect(both.total.newCount).toBe(both.combined.reduce((n, c) => n + c.newCount, 0));
      expect(both.rows).toHaveLength(2 * 3);
    });
  });
});

describe("leavers", () => {
  const monthNow = () => new Date().toISOString().slice(0, 7);

  it("counts a leaver once per student, branch and month with the last reason; a returned student still counts; no reason is 'none'", async () => {
    const m = monthNow();
    await inRollback(ctx("owner"), async (tx) => {
      const before = await getStudentReport(tx, ctx("owner"), { branchIds: [B1], from: m, to: m });
      const a = await newStudent(tx, B1);
      const b = await newStudent(tx, B1);
      const c = await newStudent(tx, B1);
      await setStatus(tx, a.id, "left", "price");
      await setStatus(tx, a.id, "enrolled", null);
      await setStatus(tx, a.id, "left", "schedule"); // same month, second leaving: counted once, last reason
      await setStatus(tx, b.id, "left", "price");
      await setStatus(tx, b.id, "enrolled", null); // came back: still counted this month
      await setStatus(tx, c.id, "left", null);
      const after = await getStudentReport(tx, ctx("owner"), { branchIds: [B1], from: m, to: m });
      expect(after.total.leftCount - before.total.leftCount).toBe(3);
      expect(after.total.leftByReason.schedule - before.total.leftByReason.schedule).toBe(1);
      expect(after.total.leftByReason.price - before.total.leftByReason.price).toBe(1);
      expect(after.total.leftByReason.none - before.total.leftByReason.none).toBe(1);
      const sum = Object.values(after.total.leftByReason).reduce((x, y) => x + y, 0);
      expect(sum).toBe(after.total.leftCount);
      const list = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: m, to: m, kind: "left", month: m });
      const mine = (list.items as StudentReportLeaverItem[]).filter((i) => [a.id, b.id, c.id].includes(i.studentId));
      expect(mine).toHaveLength(3);
      expect(mine.find((i) => i.studentId === b.id)!.returnedOn).not.toBeNull();
      expect(mine.find((i) => i.studentId === a.id)).toMatchObject({ leavingReason: "schedule", returnedOn: null });
      const none = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: m, to: m, kind: "left", leavingReason: "none" });
      expect((none.items as StudentReportLeaverItem[]).every((i) => i.leavingReason === null)).toBe(true);
      expect(none.items.some((i) => i.studentId === c.id)).toBe(true);
      const price = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: m, to: m, kind: "left", leavingReason: "price" });
      expect(price.items.some((i) => i.studentId === b.id)).toBe(true);
      expect(price.items.some((i) => i.studentId === a.id)).toBe(false);
    });
  });

  it("month edges follow the tenant time zone (a leaving at 00:30 local on the 1st is that month)", async () => {
    // The owner connection can set left_at; the app role has SELECT only on student_leaving.
    await inRollback(
      ctx("owner"),
      async (tx) => {
        const s = await newStudent(tx, B1);
        await setStatus(tx, s.id, "left", "moved");
        // 2026-01-31 17:30 UTC = 2026-02-01 00:30 in Asia/Ho_Chi_Minh.
        await tx.execute(sql`update student_leaving set left_at = '2026-01-31T17:30:00Z'::timestamptz where student_id = ${s.id}::uuid`);
        const jan = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: "2026-01", to: "2026-01", kind: "left" });
        const feb = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: "2026-02", to: "2026-02", kind: "left" });
        expect(jan.items.some((i) => i.studentId === s.id)).toBe(false);
        const hit = feb.items.find((i) => i.studentId === s.id) as StudentReportLeaverItem;
        expect(hit).toMatchObject({ month: "2026-02", leftOn: "2026-02-01", leavingReason: "moved" });
        // End of month: 2026-02-28 16:59 UTC is still 23:59 local on the 28th; 17:00 UTC is March.
        await tx.execute(sql`update student_leaving set left_at = '2026-02-28T17:00:00Z'::timestamptz where student_id = ${s.id}::uuid`);
        const r = await getStudentReport(tx, ctx("owner"), { branchIds: [B1], from: "2026-02", to: "2026-03" });
        const stu = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: "2026-02", to: "2026-03", kind: "left", month: "2026-03" });
        expect(stu.items.some((i) => i.studentId === s.id)).toBe(true);
        expect(r.months).toEqual(["2026-02", "2026-03"]);
      },
      () => owner.db,
    );
  });

  it("a leaver now at a branch the caller does not hold shows without a name", async () => {
    const m = monthNow();
    await inRollback(
      ctx("owner"),
      async (tx) => {
        const e = await enrol(tx, B1, "2026-01-05");
        const s = { id: e.studentId };
        await tx.execute(sql`select * from app_record_payment(${e.enrolmentId}::uuid, 6000000::bigint, 'cash', '2026-01-12T09:00:00+07:00'::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
        await setStatus(tx, s.id, "left", "moved");
        // A branch transfer moves the student to branch 2; the leaving row stays at branch 1.
        await tx.execute(sql`select * from app_transfer_enrolment(${e.enrolmentId}::uuid, ${STARTERS.id}::uuid, ${B2}::uuid, '2026-02-05'::date,
            '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`);
        const [moved] = await rows<{ branch_id: string }>(tx, sql`select branch_id from student where id = ${s.id}::uuid`);
        expect(moved.branch_id).toBe(B2);
        const bm = ctx("branch_manager");
        expect(bm.branchIds).toEqual([B1]);
        await setRequestContext(tx, bm);
        const list = await listStudentReportItems(tx, bm, { branchIds: [B1], from: m, to: m, kind: "left" });
        const hit = list.items.find((i) => i.studentId === s.id) as StudentReportLeaverItem | undefined;
        expect(hit).toMatchObject({ studentName: null, studentCode: null, branchId: B1 });
      },
    );
  });
});

describe("dashboard extras (#384)", () => {
  const extras = (tx: Tx, c: StaffContext, branchIds: string[], withPauses: boolean, from = FROM, to = TO) => getStudentDashboardExtras(tx, c, { branchIds, from, to, withPauses });

  it("headcount is a month-end balance with one point per month from the month before the range; pauses and leavers move it", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await extras(tx, ctx("owner"), [B1], true);
      expect(before.headcount.map((p) => p.month)).toEqual(["2025-12", "2026-01", "2026-02", "2026-03"]);
      // Studying in January and February (ends 2026-02-15), another from February on, paused on 2026-03-31.
      const a = await enrol(tx, B1, "2026-01-05");
      await tx.execute(sql`update enrolment set end_date = '2026-02-15' where id = ${a.enrolmentId}::uuid`);
      const b = await enrol(tx, B1, "2026-02-10");
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason) values (${A.id}, ${B1}, ${b.enrolmentId}, '2026-03-20', '2026-04-10', 'Việc gia đình (mẫu)')`);
      // A cancelled enrolment never counts.
      await enrol(tx, B1, "2026-01-06", { status: "cancelled" });
      const after = await extras(tx, ctx("owner"), [B1], true);
      const d = (m: string, k: "studying" | "paused") => after.headcount.find((p) => p.month === m)![k] - before.headcount.find((p) => p.month === m)![k];
      expect(d("2025-12", "studying")).toBe(0);
      expect(d("2026-01", "studying")).toBe(1);
      expect(d("2026-02", "studying")).toBe(1); // a ended on the 15th, b started on the 10th: only b at the month end
      expect(d("2026-03", "studying")).toBe(1);
      expect(d("2026-02", "paused")).toBe(0);
      expect(d("2026-03", "paused")).toBe(1);
      // Without the pause permission the paused count is not read at all.
      const blind = await extras(tx, ctx("owner"), [B1], false);
      expect(blind.headcount.every((p) => p.paused === 0)).toBe(true);
      expect(blind.headcount.find((p) => p.month === "2026-03")!.studying).toBe(after.headcount.find((p) => p.month === "2026-03")!.studying);
    });
  });

  it("new enrolments by course add up to the report's new figure, for the same branches", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await enrol(tx, B1, "2026-01-05");
      await enrol(tx, B1, "2026-02-05", { courseId: OTHER_B1.id });
      const [rep, ex] = await Promise.all([report(tx, ctx("owner"), [B1]), extras(tx, ctx("owner"), [B1], true)]);
      expect(ex.newByCourse.reduce((n, c) => n + c.count, 0)).toBe(rep.total.newCount);
      expect(ex.newByCourse.find((c) => c.courseId === OTHER_B1.id)!.count).toBeGreaterThanOrEqual(1);
    });
  });

  it("the same permission rules as the report: HR is refused, a branch manager sees their branch, another branch is refused", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await forbidden(extras(tx, ctx("hr"), [B1], false));
      await forbidden(extras(tx, ctx("branch_manager"), [B2 === user("branch_manager").branchIds[0] ? B1 : B2], false));
      const own = await extras(tx, ctx("branch_manager"), user("branch_manager").branchIds, true);
      expect(own.headcount.length).toBe(4);
    });
  });
});

describe("lists, audit and the file", () => {
  it("list loads write one student_report.list_viewed per branch with that branch's rows, never names", async () => {
    const m = new Date().toISOString().slice(0, 7);
    await inRollback(ctx("owner"), async (tx) => {
      const q = { branchIds: [B1], from: m, to: m, kind: "left" as const, month: m, leavingReason: "price" as const };
      const item = (branchId: string) => ({ branchId });
      await recordStudentReportListView(tx, ctx("owner"), q, [item(B1), item(B1), item(B1), item(B1)]);
      await recordStudentReportListView(tx, ctx("owner"), { ...q, branchIds: [B1, B2], kind: "new", month: undefined, leavingReason: undefined }, [item(B1), item(B2)].concat(item(B2)));
      const entries = await rows<{ entity_type: string; entity_id: string | null; branch_id: string | null; data: Record<string, unknown> }>(
        tx,
        sql`select entity_type, entity_id, branch_id, data from audit_log where action = 'student_report.list_viewed' order by occurred_at, id`,
      );
      expect(entries).toHaveLength(3);
      expect(entries[0]).toMatchObject({ entity_type: "branch", entity_id: B1, branch_id: B1, data: { kind: "left", month: m, leavingReason: "price", rows: 4, branchCount: 1 } });
      const multi = entries.slice(1).sort((a, b) => String(a.branch_id).localeCompare(String(b.branch_id)));
      expect(multi.map((x) => [x.entity_type, x.branch_id, x.data.rows, x.data.branchCount])).toEqual(
        [[B1, 1], [B2, 2]].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).map(([b, n]) => ["branch", b, n, 2]),
      );
      expect(entries[1].data).not.toHaveProperty("month");
      expect(entries[1].data).not.toHaveProperty("leavingReason");
    });
  });

  it("after a branch transfer the old branch's enrolment list keeps the row the summary counts, without a name", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const e = await enrol(tx, B1, "2026-01-05");
      await tx.execute(sql`select * from app_record_payment(${e.enrolmentId}::uuid, 6000000::bigint, 'cash', '2026-01-12T09:00:00+07:00'::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
      await tx.execute(sql`select * from app_transfer_enrolment(${e.enrolmentId}::uuid, ${STARTERS.id}::uuid, ${B2}::uuid, '2026-02-05'::date,
          '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`);
      const bm = ctx("branch_manager");
      await setRequestContext(tx, bm);
      const r = await getStudentReport(tx, bm, { branchIds: [B1], from: "2026-01", to: "2026-01" });
      const list = await listStudentReportItems(tx, bm, { branchIds: [B1], from: "2026-01", to: "2026-01", kind: "new" });
      expect(r.total.newCount).toBeGreaterThan(0);
      expect(list.items).toHaveLength(r.total.newCount);
      expect(list.items.find((i) => i.studentId === e.studentId)).toMatchObject({ studentName: null, studentCode: null, branchId: B1 });
    });
  });

  it("a list holds at most the page size and says when it was cut", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      for (let i = 0; i < 3; i++) await enrol(tx, B1, "2026-01-05");
      const cut = await listStudentReportItems(tx, ctx("owner"), { branchIds: [B1], from: "2026-01", to: "2026-01", kind: "new" }, 2);
      expect(cut.items).toHaveLength(2);
      expect(cut.truncated).toBe(true);
      expect(STUDENT_REPORT_LIST_PAGE_MAX).toBe(200);
    });
  });

  it("the file has three sheets, one audit entry per branch exported, and no amounts", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const e = await enrol(tx, B1, "2026-02-05");
      const { bytes, fileName } = await buildStudentReportFile(tx, ctx("owner"), { branchIds: [B1, B2], from: "2026-01", to: "2026-03" }, labels, undefined, new Date("2026-04-02T03:00:00Z"));
      expect(fileName).toBe("hoc-vien-2026-01-2026-03-20260402.xlsx");
      const zip = unzipSync(bytes);
      const text = strFromU8(zip["xl/sharedStrings.xml"]);
      expect(Object.keys(zip).filter((k) => k.startsWith("xl/worksheets/sheet"))).toHaveLength(3);
      for (const name of ["Tổng hợp", "Ghi danh", "Ngừng học"]) expect(strFromU8(zip["xl/workbook.xml"])).toContain(name);
      expect(text).not.toMatch(/Số tiền|Giá|Hoa hồng/);
      expect(e.enrolmentId).toBeTruthy();
      const entries = await rows<{ branch_id: string; data: Record<string, unknown> }>(tx, sql`select branch_id, data from audit_log where action = 'student_report.exported' order by branch_id`);
      expect(entries.map((x) => x.branch_id).sort()).toEqual([B1, B2].sort());
      expect(entries[0].data).toMatchObject({ month: "2026-01", toMonth: "2026-03", truncated: false, branchCount: 2 });
    });
  });
});
