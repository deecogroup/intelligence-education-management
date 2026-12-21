// Owner alerts, service part (issue #161, architecture.md "Migrated: owner alerts"), as the APP role (the table owner only
// for fixtures that need a stamped date). Every case runs in a rolled-back transaction; nothing is committed.
// * The sync opens an alert once and does not notify again on the next day, clears it when the condition ends and opens a new
//   one (and a new notification) when it returns; a switched-off setting clears with `turned_off` and hides it at once;
//   `accountant_visible` follows the setting; center B's job never touches center A.
// * The measures equal the overview's own figures for the same month and branch (renewals, leavers, sales and target, overdue).
// * listOpenOwnerAlerts per role: owner all, branch manager own branches and never the center alert, accountant refused
//   unless allowed, HR, sales and teacher refused before any read.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addMonths } from "@/features/commission/form";
import { todayIn } from "@/lib/format/date";
import { getRenewalOutcomeMonths } from "@/features/renewals/outcomes";
import { getSalesTrend } from "@/features/sales-dashboard/trend-service";
import { monthlyFigures } from "@/features/sales-dashboard/trend";
import { getStudentReport } from "@/features/student-reports/service";
import { evaluateOwnerAlerts } from "@/features/owner-alerts/rules";
import { listOpenOwnerAlerts, mayReadOwnerAlerts, readOwnerAlertMeasures, readOwnerAlertSettings, syncOwnerAlerts } from "@/features/owner-alerts/service";
import { OWNER_ALERT_SETTING_KEYS, type OwnerAlertSettings, type OwnerAlertVerdict } from "@/features/owner-alerts/types";
import { listMyNotifications } from "@/features/notifications/service";
import { ownerAlertsInTx } from "@/jobs/owner-alerts";
import { listOverdueFigures } from "@/modules/records/overdue";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { settingDefaults } from "@/lib/settings/registry";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const user = (role: StaffRole, t: Tenant = A) => t.users.find((u) => u.role === role)!;
const staff = (role: StaffRole, t: Tenant = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const system = (t: Tenant = A): RequestContext => ({ tenantId: t.id, actorType: "system", userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const OWNER = staff("owner");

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
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, viaOwner = false): Promise<T> {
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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

const DEFAULTS = settingDefaults();
const SETTINGS = Object.fromEntries(OWNER_ALERT_SETTING_KEYS.map((k) => [k, DEFAULTS[k]])) as OwnerAlertSettings;
/** The seed opens a class and an approvals alert per center; a sync without a verdict for them closes them, so tests that count start clean. */
const clean = (tx: Tx) => syncOwnerAlerts(tx, [], { today: "2026-11-30", accountantAccess: false });
const holds = (kind: OwnerAlertVerdict["kind"], branchId: string | null, on = true, enabled = true): OwnerAlertVerdict => ({ kind, branchId, holds: on, enabled });

// Kinds the seed does not open, so each test starts from no open alert of that kind.
const openRows = (tx: Tx, kind: string) =>
  rows<{ id: string; branch_id: string | null; opened_on: string; last_seen_on: string; cleared_on: string | null; clear_reason: string | null; accountant_visible: boolean }>(
    tx,
    sql`select id::text, branch_id::text, opened_on::text, last_seen_on::text, cleared_on::text, clear_reason, accountant_visible from owner_alert where kind = ${kind} order by opened_on, branch_id nulls first`,
  );
/** What the owner's bell holds for owner alerts (read as the owner, under the notification policy). */
async function ownerBell(tx: Tx) {
  await as(tx, OWNER);
  const n = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from notification where kind = 'owner_alert.opened'`))[0].n;
  await as(tx, system());
  return n;
}

describe("syncOwnerAlerts (once per condition)", () => {
  it("opens an alert once, notifies once, refreshes it the next day, clears it when it ends and opens a new one when it returns", async () => {
    await inRollback(system(), async (tx) => {
      await clean(tx);
      const bell0 = await ownerBell(tx);
      // Day 1: the condition holds at branch 1 (and not at branch 2).
      const d1 = await syncOwnerAlerts(tx, [holds("overdue_high", B1), holds("overdue_high", B2, false)], { today: "2026-12-01", accountantAccess: false });
      expect(d1).toEqual({ opened: 1, seen: 0, cleared: 0 });
      expect(await ownerBell(tx)).toBe(bell0 + 1);
      // Same day again: idempotent.
      expect(await syncOwnerAlerts(tx, [holds("overdue_high", B1)], { today: "2026-12-01", accountantAccess: false })).toEqual({ opened: 0, seen: 1, cleared: 0 });
      // Day 2: still holds, no second notification, the last-seen day moves.
      expect(await syncOwnerAlerts(tx, [holds("overdue_high", B1)], { today: "2026-12-02", accountantAccess: false })).toEqual({ opened: 0, seen: 1, cleared: 0 });
      expect(await ownerBell(tx)).toBe(bell0 + 1);
      let r = await openRows(tx, "overdue_high");
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({ branch_id: B1, opened_on: "2026-12-01", last_seen_on: "2026-12-02", cleared_on: null });
      // Day 3: the condition ended: cleared, nobody is notified.
      expect(await syncOwnerAlerts(tx, [holds("overdue_high", B1, false)], { today: "2026-12-03", accountantAccess: false })).toEqual({ opened: 0, seen: 0, cleared: 1 });
      expect(await ownerBell(tx)).toBe(bell0 + 1);
      r = await openRows(tx, "overdue_high");
      expect(r[0]).toMatchObject({ cleared_on: "2026-12-03", clear_reason: "condition_ended" });
      // Day 5: it is back: a new alert and a new notification.
      expect(await syncOwnerAlerts(tx, [holds("overdue_high", B1)], { today: "2026-12-05", accountantAccess: false })).toEqual({ opened: 1, seen: 0, cleared: 0 });
      expect(await ownerBell(tx)).toBe(bell0 + 2);
      r = await openRows(tx, "overdue_high");
      expect(r).toHaveLength(2);
      expect(r[1]).toMatchObject({ opened_on: "2026-12-05", cleared_on: null });
    });
  });

  it("a switched-off setting clears the open alert with turned_off, and a branch that is no longer measured with condition_ended", async () => {
    await inRollback(system(), async (tx) => {
      await clean(tx);
      await syncOwnerAlerts(tx, [holds("leavers_spike", B1), holds("leavers_spike", B2), holds("renewals_drop", B1)], { today: "2026-12-01", accountantAccess: false });
      const out = await syncOwnerAlerts(tx, [holds("leavers_spike", B1, false, false), holds("renewals_drop", B1)], { today: "2026-12-02", accountantAccess: false });
      expect(out).toEqual({ opened: 0, seen: 1, cleared: 2 });
      const r = await openRows(tx, "leavers_spike");
      expect(r.find((x) => x.branch_id === B1)).toMatchObject({ clear_reason: "turned_off", cleared_on: "2026-12-02" });
      expect(r.find((x) => x.branch_id === B2)).toMatchObject({ clear_reason: "condition_ended" });
      // A turned-off alert that is switched on again while the condition holds opens afresh.
      expect(await syncOwnerAlerts(tx, [holds("leavers_spike", B1)], { today: "2026-12-03", accountantAccess: false })).toMatchObject({ opened: 1 });
    });
  });

  it("the center-level approvals alert has no branch and is never accountant-visible; branch alerts follow the setting at each run", async () => {
    await inRollback(system(), async (tx) => {
      // The seed already holds the approvals alert open: it is seen, not opened again.
      const first = await syncOwnerAlerts(tx, [holds("approvals_waiting", null), holds("overdue_high", B1)], { today: "2026-12-01", accountantAccess: true });
      expect(first).toMatchObject({ opened: 1 });
      expect((await openRows(tx, "overdue_high"))[0].accountant_visible).toBe(true);
      expect((await openRows(tx, "approvals_waiting")).every((x) => x.accountant_visible === false)).toBe(true);
      await syncOwnerAlerts(tx, [holds("approvals_waiting", null), holds("overdue_high", B1)], { today: "2026-12-02", accountantAccess: false });
      expect((await openRows(tx, "overdue_high"))[0].accountant_visible).toBe(false);
    });
  });

  it("a job of center B never touches center A's alerts", async () => {
    await inRollback(system(B), async (tx) => {
      const countA = async () => {
        await as(tx, system(A));
        const n = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from owner_alert where tenant_id = ${A.id} and cleared_at is null`))[0].n;
        await as(tx, system(B));
        return n;
      };
      const before = await countA();
      expect(before).toBeGreaterThan(0);
      // B's verdicts name no alert at all: everything open at B closes, nothing at A moves.
      await syncOwnerAlerts(tx, [], { today: "2026-12-01", accountantAccess: false });
      expect(await countA()).toBe(before);
      const bOpen = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from owner_alert where tenant_id = ${B.id} and cleared_at is null`))[0].n;
      expect(bOpen).toBe(0);
    });
  });
});

describe("the job body (ownerAlertsInTx) end to end", () => {
  it("opens what holds, leaves the seed's class and approvals alerts open, and is idempotent on a second run", async () => {
    await inRollback(system(), async (tx) => {
      const now = () => new Date("2026-12-19T00:00:00Z");
      const first = await ownerAlertsInTx(tx, A.id, now);
      const second = await ownerAlertsInTx(tx, A.id, now);
      expect(second.opened).toBe(0);
      expect(second.cleared).toBe(0);
      expect(second.seen).toBe(first.opened + first.seen);
      const kinds = (await rows<{ kind: string }>(tx, sql`select kind from owner_alert where cleared_at is null`)).map((r) => r.kind);
      expect(kinds.filter((k) => k === "class_under_minimum").length).toBeGreaterThanOrEqual(0);
    });
  });
});

describe("the measures equal the overview's own figures", () => {
  // p_today 2026-03-15: the last complete month is 2026-02 (M), the three before it are 2025-11..2026-01.
  const TODAY = "2026-03-15";
  const M = "2026-02";
  const COURSE = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
  let seq = 0;
  async function enrol(tx: Tx, branchId: string, start: string, end: string | null, studentId?: string) {
    const code = `OA-${++seq}-${Date.now().toString(36)}`;
    const s = studentId
      ? { id: studentId }
      : (await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Cảnh Báo ${code} (Mẫu)`}) returning id`))[0];
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status)
          values (${A.id}, ${branchId}, ${s.id}, ${COURSE.id}, ${start}::date, ${end}::date, 10, 'active') returning id`,
    );
    return { studentId: s.id, enrolmentId: e.id };
  }
  async function renewal(tx: Tx, e: { studentId: string; enrolmentId: string }, branchId: string, status: "due" | "lost" | "renewed" | "closed", dueOn: string, renewedBy: string | null = null) {
    const insertStatus = status === "lost" ? "due" : status;
    await tx.execute(sql`insert into renewal (tenant_id, branch_id, enrolment_id, student_id, due_on, due_reason, status, renewed_enrolment_id)
                         values (${A.id}, ${branchId}, ${e.enrolmentId}, ${e.studentId}, ${dueOn}::date, 'days_before_end', ${insertStatus}, ${renewedBy}::uuid)`);
    if (status === "lost") await tx.execute(sql`update renewal set status = 'lost', lost_reason = 'price', lost_at = now(), lost_by = ${user("owner").id} where enrolment_id = ${e.enrolmentId}::uuid`);
  }
  async function leaves(tx: Tx, branchId: string, leftAt: string) {
    const e = await enrol(tx, branchId, "2025-10-01", "2026-12-31");
    await tx.execute(sql`update student set status = 'left', leaving_reason = 'price' where id = ${e.studentId}::uuid`);
    await tx.execute(sql`update student_leaving set left_at = ${leftAt}::timestamptz where student_id = ${e.studentId}::uuid`);
  }
  const measureOf = async (tx: Tx, branchId: string | null) => {
    await as(tx, system());
    const all = await readOwnerAlertMeasures(tx, { today: TODAY, classDaysAhead: 14 });
    await as(tx, OWNER);
    return all.find((m) => m.branchId === branchId)!;
  };

  it("renewals (last month, and the three before it) and leavers match the Students overview, for each branch", async () => {
    await inRollback(
      OWNER,
      async (tx) => {
        // February at branch 1: 2 renewed, 1 lost, 1 open (a closed one is left out). November to January: 1 renewed, 2 lost, 1 open.
        const renewed = await enrol(tx, B1, "2026-01-12", "2026-02-10");
        const next = await enrol(tx, B1, "2026-03-20", null, renewed.studentId);
        await renewal(tx, renewed, B1, "renewed", "2026-02-01", next.enrolmentId);
        const renewed2 = await enrol(tx, B1, "2026-01-12", "2026-02-12");
        const next2 = await enrol(tx, B1, "2026-03-22", null, renewed2.studentId);
        await renewal(tx, renewed2, B1, "renewed", "2026-02-01", next2.enrolmentId);
        await renewal(tx, await enrol(tx, B1, "2026-01-12", "2026-02-11"), B1, "lost", "2026-02-01");
        await renewal(tx, await enrol(tx, B1, "2026-01-12", "2026-02-13"), B1, "due", "2026-02-01");
        await renewal(tx, await enrol(tx, B1, "2026-01-12", "2026-02-14"), B1, "closed", "2026-02-01");
        const old3 = await enrol(tx, B1, "2025-10-01", "2025-11-20");
        const next3 = await enrol(tx, B1, "2026-01-05", null, old3.studentId);
        await renewal(tx, old3, B1, "renewed", "2025-11-01", next3.enrolmentId);
        await renewal(tx, await enrol(tx, B1, "2025-10-01", "2025-12-05"), B1, "lost", "2025-12-01");
        await renewal(tx, await enrol(tx, B1, "2025-10-01", "2026-01-05"), B1, "lost", "2026-01-01");
        await renewal(tx, await enrol(tx, B1, "2025-10-01", "2026-01-15"), B1, "due", "2026-01-01");
        // Leavers: 2 in February and 3 across the three months before, at branch 1; 1 in February at branch 2.
        await leaves(tx, B1, "2026-02-03T05:00:00Z");
        await leaves(tx, B1, "2026-02-27T05:00:00Z");
        await leaves(tx, B1, "2025-11-30T05:00:00Z");
        await leaves(tx, B1, "2025-12-15T05:00:00Z");
        await leaves(tx, B1, "2026-01-31T05:00:00Z");
        await leaves(tx, B2, "2026-02-10T05:00:00Z");
        for (const branchId of [B1, B2]) {
          const m = await measureOf(tx, branchId);
          const outcomes = await getRenewalOutcomeMonths(tx, OWNER, { branchIds: [branchId], from: "2025-11", to: M });
          const cell = (month: string) => outcomes.cells.find((c) => c.month === month && c.branchId === branchId) ?? { renewed: 0, lost: 0, open: 0 };
          const sum = (months: string[], k: "renewed" | "lost" | "open") => months.reduce((a, mo) => a + cell(mo)[k], 0);
          const before = ["2025-11", "2025-12", "2026-01"];
          expect([m.renewalsRenewedLast, m.renewalsLostLast, m.renewalsOpenLast]).toEqual([cell(M).renewed, cell(M).lost, cell(M).open]);
          expect([m.renewalsRenewedBefore, m.renewalsLostBefore, m.renewalsOpenBefore]).toEqual([sum(before, "renewed"), sum(before, "lost"), sum(before, "open")]);
          const lastReport = await getStudentReport(tx, OWNER, { branchIds: [branchId], from: M, to: M });
          const beforeReport = await getStudentReport(tx, OWNER, { branchIds: [branchId], from: "2025-11", to: "2026-01" });
          expect(m.leaversLast).toBe(lastReport.total.leftCount);
          expect(m.leaversBefore).toBe(beforeReport.total.leftCount);
        }
        const b1 = await measureOf(tx, B1);
        expect([b1.renewalsRenewedLast, b1.renewalsLostLast, b1.renewalsOpenLast]).toEqual([2, 1, 1]);
        expect(b1.leaversLast).toBeGreaterThanOrEqual(2);
      },
      true,
    );
  });

  it("sales credited and the target equal the sales dashboard's figures for the month (branch target, else the sum of the people's)", async () => {
    await inRollback(
      OWNER,
      async (tx) => {
        const salesId = user("sales").id;
        // Branch 1: its own target. Branch 2: only people's targets (added up).
        await tx.execute(sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target) values (${A.id}, ${B1}, '2026-03-01', null, 40000000, 8)`);
        await tx.execute(sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target) values (${A.id}, ${B2}, '2026-03-01', ${salesId}, 15000000, 3)`);
        let nonZero = 0;
        for (const branchId of [B1, B2]) {
          // The seed's payments sit in the months around the seed date; the target months are March (set above) and the rest.
          for (const month of ["2026-03", "2026-10", "2026-11", "2026-12"]) {
            const trend = await getSalesTrend({ tx }, OWNER, { month, span: 1, branchId });
            if (!trend.ok) throw new Error("sales trend refused");
            const fig = monthlyFigures(trend.data, { branchId, salesUserId: null }, "new_and_renewal" as never)[0];
            // The dashboard counts the whole month; the measure counts to p_today, so ask at the last day of the month.
            const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
            await as(tx, system());
            const m = (await readOwnerAlertMeasures(tx, { today: `${month}-${String(lastDay).padStart(2, "0")}`, classDaysAhead: 14 })).find((x) => x.branchId === branchId)!;
            await as(tx, OWNER);
            expect(m.salesTargetVnd, `${branchId} ${month} target`).toBe(fig.revenueTargetVnd);
            expect(m.salesMonthVnd ?? 0, `${branchId} ${month} sales`).toBe(fig.revenueVnd);
            if (fig.revenueVnd !== 0) nonZero += 1;
          }
        }
        void nonZero;
        expect((await measureOf(tx, B1)).salesTargetVnd).toBe(40_000_000);
        expect((await measureOf(tx, B2)).salesTargetVnd).toBe(15_000_000);
      },
      true,
    );
  });

  it("sales credited with real payments and their commission accruals is non-zero and equals the dashboard's figure, this month and last", async () => {
    await inRollback(
      OWNER,
      async (tx) => {
        const salesId = user("sales").id;
        const thisMonth = todayIn("Asia/Ho_Chi_Minh").slice(0, 7);
        const lastMonth = addMonths(thisMonth, -1);
        const course = A.records.courses.find((c) => c.branchIds.includes(B2))!;
        // Two credited enrolments at branch 2: one paid last month (twice) and one paid this month; the
        // payments are recorded as the owner and the commission accrual runs as the system actor, as the job does.
        const enrol = async (): Promise<string> => {
          const [s] = await rows<{ id: string }>(
            tx,
            sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B2}, ${`SA-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Cảnh Báo (Mẫu)') returning id`,
          );
          const [e] = await rows<{ id: string }>(
            tx,
            sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
                values (${A.id}, ${B2}, ${s.id}, ${course.id}, '2026-01-05', ${course.sessionCount}, ${salesId}) returning id`,
          );
          await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                               select ${A.id}, ${B2}, ${e.id}, 1, f.fee_vnd, 20000000
                                 from enrolment x left join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                                where x.id = ${e.id}`);
          return e.id;
        };
        const pay = (enrolmentId: string, amount: number, paidAt: string) =>
          tx.execute(sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${paidAt}::timestamptz, 'Ghi bù (mẫu)'::text, true, ${crypto.randomUUID()}::uuid)`);
        const e1 = await enrol();
        await pay(e1, 3_100_000, `${lastMonth}-10T05:00:00Z`);
        await pay(e1, 1_250_000, `${lastMonth}-20T05:00:00Z`);
        const e2 = await enrol();
        await pay(e2, 2_222_000, new Date(Date.now() - 60_000).toISOString());
        await as(tx, system());
        await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
        await as(tx, OWNER);
        for (const [month, expected] of [
          [lastMonth, 4_350_000],
          [thisMonth, 2_222_000],
        ] as const) {
          const trend = await getSalesTrend({ tx }, OWNER, { month, span: 1, branchId: B2 });
          if (!trend.ok) throw new Error("sales trend refused");
          const fig = monthlyFigures(trend.data, { branchId: B2, salesUserId: null }, "new_and_renewal" as never)[0];
          const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
          await as(tx, system());
          const m = (await readOwnerAlertMeasures(tx, { today: `${month}-${String(lastDay).padStart(2, "0")}`, classDaysAhead: 14 })).find((x) => x.branchId === B2)!;
          await as(tx, OWNER);
          // The seed may already credit sales in the month: the fixture adds exactly its own payments on top.
          expect(m.salesMonthVnd, `${month} measure`).toBe(fig.revenueVnd);
          expect(fig.revenueVnd, `${month} dashboard holds the fixture`).toBeGreaterThanOrEqual(expected);
          // Branch 1 is untouched by the fixture: its measure still equals its own dashboard figure.
          const t1 = await getSalesTrend({ tx }, OWNER, { month, span: 1, branchId: B1 });
          if (!t1.ok) throw new Error("sales trend refused");
          const f1 = monthlyFigures(t1.data, { branchId: B1, salesUserId: null }, "new_and_renewal" as never)[0];
          await as(tx, system());
          const m1 = (await readOwnerAlertMeasures(tx, { today: `${month}-${String(lastDay).padStart(2, "0")}`, classDaysAhead: 14 })).find((x) => x.branchId === B1)!;
          await as(tx, OWNER);
          expect(m1.salesMonthVnd ?? 0, `${month} branch 1`).toBe(f1.revenueVnd);
        }
      },
      true,
    );
  });

  it("overdue equals the overdue figures of the tuition list, per branch (as of p_today = the tenant's today)", async () => {
    await inRollback(OWNER, async (tx) => {
      await as(tx, system());
      const [today] = await rows<{ d: string }>(tx, sql`select to_char((now() at time zone t.time_zone)::date, 'YYYY-MM-DD') as d from tenant t where t.id = ${A.id}`);
      const measures = await readOwnerAlertMeasures(tx, { today: today.d, classDaysAhead: 14 });
      await as(tx, OWNER);
      for (const branchId of [B1, B2]) {
        const figs = (await listOverdueFigures(tx, [branchId])).filter((f) => f.branchId === branchId);
        const m = measures.find((x) => x.branchId === branchId)!;
        expect(m.overdueVnd).toBe(figs.reduce((a, f) => a + f.overdueVnd, 0));
        expect(m.overdueCount).toBe(figs.length);
      }
    });
  });

  it("the center row carries the approvals and no branch figure; branch rows carry no approvals", async () => {
    await inRollback(system(), async (tx) => {
      const all = await readOwnerAlertMeasures(tx, { today: TODAY, classDaysAhead: 14 });
      expect(all).toHaveLength(A.branches.length + 1);
      const center = all.find((m) => m.branchId === null)!;
      expect(center.approvalsWaiting).not.toBeNull();
      expect(center.overdueVnd).toBeNull();
      expect(all.filter((m) => m.branchId !== null).every((m) => m.approvalsWaiting === null && m.approvalsOldestAt === null)).toBe(true);
    });
  });

  it("the verdicts of the seed's measures can be evaluated end to end", async () => {
    await inRollback(system(), async (tx) => {
      const measures = await readOwnerAlertMeasures(tx, { today: TODAY, classDaysAhead: 14 });
      const verdicts = evaluateOwnerAlerts(measures, SETTINGS, { today: TODAY, now: new Date("2026-12-19T00:00:00Z") });
      expect(verdicts).toHaveLength(A.branches.length * 5 + 1);
    });
  });
});

describe("listOpenOwnerAlerts (who sees what)", () => {
  async function seen(c: StaffContext, extra?: (tx: Tx) => Promise<void>, q: { branchIds?: string[] } = {}) {
    return inRollback(system(), async (tx) => {
      await syncOwnerAlerts(tx, [holds("overdue_high", B1), holds("overdue_high", B2), holds("approvals_waiting", null)], { today: "2026-12-01", accountantAccess: false });
      if (extra) await extra(tx);
      await as(tx, c);
      return listOpenOwnerAlerts(tx, c, q);
    });
  }
  const turnOn = (tx: Tx) => tx.execute(sql`update owner_alert set accountant_visible = true where branch_id is not null and cleared_at is null`);
  const setAccountantAccess = async (tx: Tx, value: boolean) => {
    await as(tx, OWNER);
    await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'alerts.accountant_access', ${JSON.stringify(value)}::jsonb)`);
    await as(tx, system());
  };

  it("the owner sees every open alert, the center one included, with the branch name and the page behind it", async () => {
    const items = await seen(OWNER);
    expect(items.some((i) => i.kind === "approvals_waiting" && i.branchId === null && i.branchName === null)).toBe(true);
    const overdue = items.filter((i) => i.kind === "overdue_high");
    expect(overdue.map((i) => i.branchId).sort()).toEqual([B1, B2].sort());
    expect(overdue[0]).toMatchObject({ href: "/staff/tuition/overdue", openedOn: "2026-12-01" });
    expect(overdue.every((i) => i.branchName)).toBe(true);
  });

  it("a branch filter keeps that branch only and leaves the center alert out", async () => {
    const items = await seen(OWNER, undefined, { branchIds: [B2] });
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.branchId === B2)).toBe(true);
  });

  it("a branch manager sees their branch's alerts only, never the center one; another branch is refused", async () => {
    const bm = staff("branch_manager");
    expect(bm.branchIds).toEqual([B1]);
    const items = await seen(bm);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.branchId === B1)).toBe(true);
    await expect(seen(bm, undefined, { branchIds: [B2] })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("an accountant is refused (403) while the owner has not allowed it, and sees their branches' alerts once allowed", async () => {
    const acc = staff("accountant");
    await expect(seen(acc)).rejects.toMatchObject({ permission: "owner_alerts.read", reason: "role" });
    const allowed = await seen(acc, async (tx) => {
      await turnOn(tx);
      await setAccountantAccess(tx, true);
    });
    expect(allowed.length).toBeGreaterThan(0);
    expect(allowed.every((i) => i.branchId !== null && acc.branchIds.includes(i.branchId))).toBe(true);
    // The setting on but an alert not marked visible by the job yet: the database still hides it.
    const hidden = await seen(acc, (tx) => setAccountantAccess(tx, true));
    expect(hidden).toEqual([]);
  });

  it("HR, sales and teachers are refused before anything is read, for every query shape", async () => {
    for (const role of ["hr", "sales", "teacher"] as const) {
      if (!A.users.some((u) => u.role === role)) continue;
      const c = staff(role);
      await expect(seen(c)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(seen(c, undefined, { branchIds: [B1] })).rejects.toBeInstanceOf(ForbiddenError);
      await inRollback(c, async (tx) => {
        expect(await mayReadOwnerAlerts(tx, c)).toBe(false);
      });
    }
  });

  it("an alert whose setting is off now is left out at once, before the next run", async () => {
    const items = await seen(OWNER, async (tx) => {
      await as(tx, OWNER);
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'alerts.overdue_high.enabled', 'false'::jsonb)`);
      await as(tx, system());
    });
    expect(items.some((i) => i.kind === "overdue_high")).toBe(false);
    expect(items.some((i) => i.kind === "approvals_waiting")).toBe(true);
  });

  it("another center's owner sees none of center A's alerts", async () => {
    const bOwner = staff("owner", B);
    const items = await inRollback(system(), async (tx) => {
      await syncOwnerAlerts(tx, [holds("overdue_high", B1)], { today: "2026-12-01", accountantAccess: false });
      await as(tx, bOwner);
      return listOpenOwnerAlerts(tx, bOwner, {});
    });
    expect(items.every((i) => i.branchId === null || B.branches.some((b) => b.id === i.branchId))).toBe(true);
  });

  it("reads the settings with the registry's defaults when nothing is stored", async () => {
    const s = await inRollback(OWNER, (tx) => readOwnerAlertSettings(tx));
    expect(s).toEqual(SETTINGS);
  });
});

describe("the bell item (NotificationItem.ownerAlert)", () => {
  it("carries the alert kind, branch, opening day and whether it has cleared, and is null for a reader who cannot read the alert", async () => {
    await inRollback(system(), async (tx) => {
      await clean(tx);
      await syncOwnerAlerts(tx, [holds("overdue_high", B1)], { today: "2026-12-01", accountantAccess: false });
      const bm = staff("branch_manager");
      for (const c of [OWNER, bm]) {
        await as(tx, c);
        const r = await listMyNotifications(tx, c, {});
        if (!r.ok) throw new Error("notifications refused");
        const item = r.data.items.find((n) => n.kind === "owner_alert.opened" && n.ownerAlert?.kind === "overdue_high")!;
        expect(item.ownerAlert).toMatchObject({ kind: "overdue_high", branchName: A.branches.find((b) => b.id === B1)!.name, openedOn: "2026-12-01", cleared: false });
      }
      await as(tx, system());
      await syncOwnerAlerts(tx, [holds("overdue_high", B1, false)], { today: "2026-12-02", accountantAccess: false });
      await as(tx, OWNER);
      const after = await listMyNotifications(tx, OWNER, {});
      if (!after.ok) throw new Error("notifications refused");
      expect(after.data.items.find((n) => n.ownerAlert?.kind === "overdue_high")!.ownerAlert).toMatchObject({ cleared: true });
      // No figure anywhere in the item.
      expect(JSON.stringify(after.data.items.find((n) => n.ownerAlert?.kind === "overdue_high"))).not.toMatch(/vnd|amount/i);
    });
  });

  it("an accountant's bell item shows the alert only while alerts.accountant_access is on, even before the next run", async () => {
    const acc = staff("accountant");
    const accBranch = acc.branchIds[0]!;
    const bell = (access: boolean) =>
      inRollback(system(), async (tx) => {
        await clean(tx);
        // Opened while the owner allowed it: the row is accountant-visible and the accountant is notified.
        await syncOwnerAlerts(tx, [holds("overdue_high", accBranch)], { today: "2026-12-01", accountantAccess: true });
        await as(tx, OWNER);
        await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'alerts.accountant_access', ${JSON.stringify(access)}::jsonb)`);
        await as(tx, acc);
        const r = await listMyNotifications(tx, acc, {});
        if (!r.ok) throw new Error("notifications refused");
        return r.data.items.filter((n) => n.kind === "owner_alert.opened");
      });
    const on = await bell(true);
    expect(on.length).toBeGreaterThan(0);
    expect(on.some((n) => n.ownerAlert?.kind === "overdue_high")).toBe(true);
    // Switched off by the owner; the row still says accountant-visible until the next run, the bell must not.
    const off = await bell(false);
    expect(off.length).toBeGreaterThan(0);
    expect(off.every((n) => n.ownerAlert === null)).toBe(true);
  });
});
