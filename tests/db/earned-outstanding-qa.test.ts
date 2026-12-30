// QA gap tests for the "Earned and outstanding" report (issue #168), as the APP role with fake data:
// * reconciles with the earned-tuition report (#124) for the same month and with the tuition
//   ledger (#89) for the paid-to-date money;
// * a voided payment, an ending refund and a pause are reflected;
// * month-end boundaries are in the tenant time zone (Asia/Ho_Chi_Minh);
// * a branch manager's figures and file hold only their branches;
// * the Excel file carries exactly the figures of the report.
// Every case runs in a rolled-back transaction; nothing is committed.
import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { makeEarnedOutstandingExportLabels } from "@/features/finance-reports/labels";
import { buildEarnedOutstandingFile, getEarnedOutstandingReport } from "@/features/finance-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { getEarnedTuition, tuitionLedgerTotals } from "@/modules/records";
import vi from "../../messages/vi.json";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { centerMonth } from "./relative-dates";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): StaffContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1))!;
const MONTH_COURSE = A.records.courses.find((c) => c.billingUnit === "months")!;
const MONTH_BRANCH = B2;

const labels = makeEarnedOutstandingExportLabels((key, values) => {
  let v: unknown = vi.earnedOutstanding;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const report = (tx: Tx, c: StaffContext, branchIds: string[], month: string) => getEarnedOutstandingReport(tx, c, { branchIds, month });
const TOTAL_KEYS = ["earnedInPeriodVnd", "earnedToDateVnd", "paidVnd", "receivedNotEarnedVnd", "outstandingVnd"] as const;

/** A fresh 10-session enrolment at branch 1 for 10 000 000, starting 2026-01-05, nothing attended. Returns its id. */
async function enrol(tx: Tx): Promise<string> {
  const code = `EQ-${randomUUID().slice(0, 8)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B1}, ${code}, ${`Học Viên Đối Soát ${code} (Mẫu)`}) returning id`);
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${s.id}, ${STARTERS.id}, '2026-01-05'::date, 10) returning id`);
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${B1}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${B1}), 10000000, ${user("owner").id})`);
  return e.id;
}
async function pay(tx: Tx, enrolmentId: string, amount: number, at: string): Promise<string> {
  const [p] = await rows<{ payment_id: string }>(tx, sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${at}::timestamptz, 'Thu học phí (mẫu)', false, ${randomUUID()}::uuid)`);
  return p.payment_id;
}

describe("reconciliation with the earned-tuition report (#124) and the ledger (#89)", () => {
  for (const month of ["2026-01", "2026-06", "2026-12"]) {
    it(`${month}: grand total, branch sums and course rows equal getEarnedTuition for the same month`, async () => {
      await inRollback(ctx("owner"), async (tx) => {
        const o = ctx("owner");
        const r = await report(tx, o, [B1, B2], month);
        const e = await getEarnedTuition(tx, o, { branchIds: [B1, B2], month });
        expect(r.monthEnd).toBe(e.to);
        expect(r.total.earnedInPeriodVnd).toBe(e.totals.earnedInPeriodVnd);
        expect(r.total.earnedToDateVnd).toBe(e.totals.earnedToDateVnd);
        expect(r.total.paidVnd).toBe(e.totals.paidVnd);
        expect(r.total.receivedNotEarnedVnd).toBe(e.totals.receivedNotEarnedVnd);
        expect(r.total.outstandingVnd).toBe(e.totals.earnedNotPaidVnd);
        expect(r.total.lineCount).toBe(e.lines.length);
        // Rows add up to the total, and each branch's rows to that branch's totals.
        for (const k of TOTAL_KEYS) expect(r.rows.reduce((n, x) => n + x[k], 0)).toBe(r.total[k]);
        for (const b of [B1, B2]) {
          const mine = r.rows.filter((x) => x.branchId === b);
          expect(mine.reduce((n, x) => n + x.paidVnd, 0)).toBe(e.byBranch[b]?.paidVnd ?? 0);
          expect(mine.reduce((n, x) => n + x.earnedToDateVnd, 0)).toBe(e.byBranch[b]?.earnedToDateVnd ?? 0);
        }
      });
    });
  }
  it("earned in the period is the difference of two month ends: Dec earned-to-date = Nov earned-to-date + Dec earned", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const nov = await report(tx, o, [B1, B2], "2026-11");
      const dec = await report(tx, o, [B1, B2], "2026-12");
      // Lines that exist in both months (an enrolment can only appear later, never vanish) keep the identity per group.
      for (const g of dec.rows) {
        const before = nov.rows.find((x) => x.branchId === g.branchId && x.courseId === g.courseId);
        if (before && before.lineCount === g.lineCount) expect(g.earnedToDateVnd).toBe(before.earnedToDateVnd + g.earnedInPeriodVnd);
      }
    });
  });
  it("paid to date equals the ledger's paid total for the current month end (the ledger is as of today)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      await pay(tx, await enrol(tx), 4_000_000, "2026-01-03T00:00:00+07:00");
      const month = centerMonth();
      const r = await report(tx, o, [B1, B2], month);
      const ledger = await tuitionLedgerTotals(tx, { branchIds: [B1, B2] });
      // The report keeps enrolments active in or paid by the month end; the ledger lists every enrolment.
      // Any payment the report leaves out would be money on an enrolment that never started or ended earlier.
      expect(r.total.paidVnd).toBeLessThanOrEqual(ledger.paidVnd);
      const e = await getEarnedTuition(tx, o, { branchIds: [B1, B2], month });
      expect(r.total.paidVnd).toBe(e.totals.paidVnd);
    });
  });
  it("outstanding never exceeds the ledger's outstanding for the same enrolments (earned-not-paid is a subset of what is owed)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const month = centerMonth();
      const r = await report(tx, ctx("owner"), [B1, B2], month);
      const ledger = await tuitionLedgerTotals(tx, { branchIds: [B1, B2] });
      expect(r.total.outstandingVnd).toBeLessThanOrEqual(ledger.outstandingVnd);
    });
  });
});

describe("voids, refunds and pauses are reflected", () => {
  it("a voided payment leaves received-not-earned and paid exactly as before it", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const e = await enrol(tx);
      const base = await report(tx, o, [B1, B2], "2026-01");
      const id = await pay(tx, e, 4_000_000, "2026-01-03T00:00:00+07:00");
      const paid = await report(tx, o, [B1, B2], "2026-01");
      expect(paid.total.paidVnd - base.total.paidVnd).toBe(4_000_000);
      await tx.execute(sql`select * from app_void_payment(${id}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      const voided = await report(tx, o, [B1, B2], "2026-01");
      // The enrolment still counts as a line (it is active in the month) but holds no money.
      for (const k of TOTAL_KEYS) expect(voided.total[k]).toBe(base.total[k]);
    });
  });
  it("an ending refund lowers paid and received-not-earned by the refund and matches the earned-tuition report", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const e = await enrol(tx);
      await pay(tx, e, 4_000_000, "2026-01-03T00:00:00+07:00");
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      const before = await report(tx, o, [B1, B2], "2026-02");
      await tx.execute(
        sql`select * from app_request_refund(${e}::uuid, 1000000::bigint, 1000000::bigint, null::integer, true,
              '2026-02-10'::date, 'Gia đình chuyển nhà (mẫu)', 'cash', '2026-02-12T00:00:00+07:00'::timestamptz, ${randomUUID()}::uuid)`,
      );
      const after = await report(tx, o, [B1, B2], "2026-02");
      expect(after.total.paidVnd - before.total.paidVnd).toBe(-1_000_000);
      expect(after.total.receivedNotEarnedVnd - before.total.receivedNotEarnedVnd).toBe(-1_000_000);
      const earned = await getEarnedTuition(tx, o, { branchIds: [B1, B2], month: "2026-02" });
      expect(after.total.paidVnd).toBe(earned.totals.paidVnd);
      expect(after.total.receivedNotEarnedVnd).toBe(earned.totals.receivedNotEarnedVnd);
      // The refunded money never turns into earned revenue or a debt.
      expect(after.total.earnedToDateVnd).toBe(before.total.earnedToDateVnd);
      expect(after.total.outstandingVnd).toBe(before.total.outstandingVnd);
    });
  });
  it("a transfer moves the group: the sum over groups still equals the earned-tuition totals afterwards", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const other = A.records.courses.find((c) => c.id !== STARTERS.id && c.billingUnit === "sessions" && c.branchIds.includes(B1))!;
      expect(other).toBeDefined();
      const e = await enrol(tx);
      await pay(tx, e, 4_000_000, "2026-01-03T00:00:00+07:00");
      await tx.execute(
        sql`select * from app_transfer_enrolment(${e}::uuid, ${other.id}::uuid, null::uuid, '2026-02-05'::date,
              '2026-02-05'::date, null::integer, null::bigint, null::uuid, 4000000::bigint, 4000000::bigint,
              null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`,
      );
      const r = await report(tx, o, [B1, B2], "2026-02");
      const earned = await getEarnedTuition(tx, o, { branchIds: [B1, B2], month: "2026-02" });
      for (const k of TOTAL_KEYS) expect(r.rows.reduce((n, x) => n + x[k], 0)).toBe(r.total[k]);
      expect(r.total.paidVnd).toBe(earned.totals.paidVnd);
      expect(r.total.receivedNotEarnedVnd).toBe(earned.totals.receivedNotEarnedVnd);
      expect(r.total.lineCount).toBe(earned.lines.length);
    });
  });
  it("a pause of a month course reduces what is earned in the period and the report equals the earned-tuition report", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const code = `EP-${randomUUID().slice(0, 8)}`;
      const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${MONTH_BRANCH}, ${code}, ${`Học Viên Tạm Dừng ${code} (Mẫu)`}) returning id`);
      const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${MONTH_BRANCH}, ${s.id}, ${MONTH_COURSE.id}, '2026-01-01'::date) returning id`);
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                           values (${A.id}, ${MONTH_BRANCH}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${MONTH_COURSE.id} and f.branch_id = ${MONTH_BRANCH}), 9000000, ${user("owner").id})`);
      const before = await report(tx, o, [MONTH_BRANCH], "2026-01");
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason) values (${A.id}, ${MONTH_BRANCH}, ${e.id}, '2026-01-11'::date, '2026-01-20'::date, 'Nghỉ bệnh (mẫu)')`);
      const after = await report(tx, o, [MONTH_BRANCH], "2026-01");
      const earned = await getEarnedTuition(tx, o, { branchIds: [MONTH_BRANCH], month: "2026-01" });
      expect(after.total.earnedInPeriodVnd).toBeLessThan(before.total.earnedInPeriodVnd);
      expect(after.total.earnedInPeriodVnd).toBe(earned.totals.earnedInPeriodVnd);
      expect(after.total.earnedToDateVnd).toBe(earned.totals.earnedToDateVnd);
    });
  });
});

describe("month-end boundary in the tenant time zone", () => {
  it("a payment at 23:59:59 on the last day (+07:00) is paid in that month; one a second later belongs to the next", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const base = await report(tx, o, [B1, B2], "2026-01");
      const baseFeb = await report(tx, o, [B1, B2], "2026-02");
      const e = await enrol(tx);
      await pay(tx, e, 1_000_000, "2026-01-31T23:59:59+07:00");
      await pay(tx, e, 2_000_000, "2026-02-01T00:00:00+07:00");
      const jan = await report(tx, o, [B1, B2], "2026-01");
      const feb = await report(tx, o, [B1, B2], "2026-02");
      expect(jan.total.paidVnd - base.total.paidVnd).toBe(1_000_000);
      expect(feb.total.paidVnd - baseFeb.total.paidVnd).toBe(3_000_000);
    });
  });
  it("the same instants written in UTC land the same way (16:59:59Z is still January, 17:00:00Z is February)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const base = await report(tx, o, [B1, B2], "2026-01");
      const e = await enrol(tx);
      await pay(tx, e, 1_000_000, "2026-01-31T16:59:59Z");
      await pay(tx, e, 2_000_000, "2026-01-31T17:00:00Z");
      const jan = await report(tx, o, [B1, B2], "2026-01");
      expect(jan.total.paidVnd - base.total.paidVnd).toBe(1_000_000);
    });
  });
  it("month ends follow the calendar: February 2028 ends on the 29th, December on the 31st", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      expect((await report(tx, ctx("owner"), [B1], "2028-02")).monthEnd).toBe("2028-02-29");
      expect((await report(tx, ctx("owner"), [B1], "2026-12")).monthEnd).toBe("2026-12-31");
      expect((await report(tx, ctx("owner"), [B1], "2026-02")).monthEnd).toBe("2026-02-28");
    });
  });
});

describe("branch manager scope", () => {
  it("page figures: only own branches, and equal to the owner's report restricted to those branches", async () => {
    const bm = ctx("branch_manager");
    await inRollback(bm, async (tx) => {
      const mine = await report(tx, bm, bm.branchIds, "2026-01");
      for (const row of mine.rows) expect(bm.branchIds).toContain(row.branchId);
      const earned = await getEarnedTuition(tx, bm, { branchIds: bm.branchIds, month: "2026-01" });
      expect(mine.total.paidVnd).toBe(earned.totals.paidVnd);
    });
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const bm2 = ctx("branch_manager");
      const mine = await report(tx, o, bm2.branchIds, "2026-01");
      const all = await report(tx, o, [B1, B2], "2026-01");
      expect(mine.rows).toEqual(all.rows.filter((x) => bm2.branchIds.includes(x.branchId)));
    });
  });
  it("export: the manager's file lists only own branches' names and audits only own branches", async () => {
    const bm = ctx("branch_manager");
    const other = A.branches.find((b) => !bm.branchIds.includes(b.id));
    expect(other).toBeDefined();
    const out = await inRollback(bm, async (tx) => {
      const file = await buildEarnedOutstandingFile(tx, bm, { branchIds: bm.branchIds, month: "2026-01" }, labels);
      const entries = await rows<{ branch_id: string }>(tx, sql`select branch_id::text as branch_id from audit_log where action = 'finance_report.exported'`);
      return { file, entries };
    });
    const text = strFromU8(unzipSync(out.file.bytes)["xl/sharedStrings.xml"]);
    expect(text).not.toContain(other!.name);
    expect(new Set(out.entries.map((e) => e.branch_id))).toEqual(new Set(bm.branchIds));
  });
});

/** Numbers of one sheet, one array per row (text cells skipped), from the worksheet XML. */
function numbersByRow(xml: string): number[][] {
  return [...xml.matchAll(/<row r="\d+">(.*?)<\/row>/g)].map((m) => [...m[1].matchAll(/<c r="[A-Z]+\d+"(?: s="\d+")?><v>(-?\d+(?:\.\d+)?)<\/v><\/c>/g)].map((c) => Number(c[1])));
}

describe("export content equals the screen figures", () => {
  it("sheet 1 holds one row per branch and course plus the total, sheet 2 the three buckets plus the total, all as numbers", async () => {
    const o = ctx("accountant");
    const { file, r } = await inRollback(o, async (tx) => {
      const month = "2026-01";
      const f = await buildEarnedOutstandingFile(tx, o, { branchIds: o.branchIds, month }, labels, undefined, new Date("2026-12-07T10:00:00Z"));
      return { file: f, r: await report(tx, o, o.branchIds, month) };
    });
    const zip = unzipSync(file.bytes);
    const s1 = numbersByRow(strFromU8(zip["xl/worksheets/sheet1.xml"])).filter((x) => x.length > 0);
    const expected1 = [...r.rows, { ...r.total }].map((x) => [x.earnedInPeriodVnd, x.earnedToDateVnd, x.paidVnd, x.receivedNotEarnedVnd, x.outstandingVnd, x.noPriceCount]);
    expect(s1).toEqual(expected1);
    const s2 = numbersByRow(strFromU8(zip["xl/worksheets/sheet2.xml"])).filter((x) => x.length > 0);
    const expected2 = [...r.overdue.buckets.map((b) => [b.amountVnd, b.enrolmentCount, b.studentCount]), [r.overdue.total.amountVnd, r.overdue.total.enrolmentCount, r.overdue.total.studentCount]];
    expect(s2).toEqual(expected2);
    // Branch and course names of every row are in the file.
    const text = strFromU8(zip["xl/sharedStrings.xml"]);
    for (const row of r.rows) {
      expect(text).toContain(row.branchName);
      expect(text).toContain(row.courseName);
    }
  });
  it("the export's month end and name follow the chosen month and today in the tenant zone", async () => {
    const o = ctx("owner");
    const f = await inRollback(o, (tx) => buildEarnedOutstandingFile(tx, o, { branchIds: [B1], month: "2026-02" }, labels, undefined, new Date("2026-12-31T18:00:00Z")));
    // 18:00Z on Dec 31 is already Jan 1 in Ho Chi Minh City.
    expect(f.fileName).toBe("doanh-thu-cong-no-2026-02-20270101.xlsx");
    expect(strFromU8(unzipSync(f.bytes)["xl/sharedStrings.xml"])).toContain("28/02/2026");
  });
});
