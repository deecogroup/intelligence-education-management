// "Cash collected, refunds, transfers and pauses" report (issue #167) end to end as the APP role
// with fake data. Every case runs in a rolled-back transaction, except the #594 block at the end:
// it commits a few payments (with their students, enrolments and prices) through a second connection
// and removes every committed row again over the owner connection when the file is done.
// * Who (AC5): owner, branch manager and accountant of the named branches; sales, HR and teachers
//   ForbiddenError before any query; a manager naming another branch is refused.
// * Cash (AC1, AC4): per month, branch and method equals an independent sum of the payment rows
//   (voided out, corrected once, imported "other" in), month edges in the tenant time zone.
// * Refunds, transfers, pauses (AC2): approved refunds only, carried money apart from cash, pauses
//   not cancelled, started / ended / active by their dates.
// * Isolation: the other center never appears; a manager sees only their branches.
// * Export (AC3): file and one audit entry per exported branch, without amounts.
import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant, withTenantSnapshot, withTenantSnapshotWrite } from "@/db/tenant";
import { makeCashExportLabels } from "@/features/finance-reports/cash-labels";
import { buildCashFile, getCashReport, getCashTotals } from "@/features/finance-reports/cash-service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { updatePause } from "@/modules/records/pauses";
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
const ZONE = "Asia/Ho_Chi_Minh";
const FROM = "2026-01";
const TO = "2026-03";

const labels = makeCashExportLabels((key, values) => {
  let v: unknown = vi.cashReport;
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

let seq = 0;
async function enrol(tx: Tx, branchId: string, courseId = STARTERS.id) {
  const code = `CR-${++seq}-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Thu Tiền ${code} (Mẫu)`}) returning id`);
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${s.id}, ${courseId}, '2026-01-05'::date, 10) returning id`);
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}), 20000000, ${user("owner").id})`);
  return { enrolmentId: e.id, studentId: s.id, code };
}
const pay = async (tx: Tx, enrolmentId: string, amount: number, method: string, at: string) =>
  (await rows<{ payment_id: string }>(tx, sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, ${method}, ${at}::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`))[0].payment_id;
const setSetting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb) on conflict (tenant_id, key) do update set value = excluded.value`);

const report = (tx: Tx, c: StaffContext, branchIds: string[], from = FROM, to = TO) => getCashReport(tx, c, { branchIds, from, to });
const cell = (r: Awaited<ReturnType<typeof report>>, month: string, branchId: string | null) => r.rows.find((x) => x.month === month && x.branchId === branchId)!;

/** The independent oracle: every payment row read raw, bucketed by the tenant-local month in JavaScript. */
async function oracleCash(tx: Tx, branchIds: string[]) {
  const all = await rows<{ branch_id: string; method: string; amount_vnd: string; paid_at: string; voided_at: string | null }>(
    tx,
    sql`select branch_id, method, amount_vnd, to_char(paid_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as paid_at, voided_at::text as voided_at from payment where branch_id = any(${sql.raw(`array['${branchIds.join("','")}']::uuid[]`)})`,
  );
  const out = new Map<string, { total: number; count: number }>();
  for (const p of all) {
    if (p.voided_at) continue;
    const month = todayIn(ZONE, new Date(p.paid_at)).slice(0, 7);
    for (const key of [`${p.branch_id}|${month}|${p.method}`, `${p.branch_id}|${month}|*`]) {
      const o = out.get(key) ?? { total: 0, count: 0 };
      o.total += Number(p.amount_vnd);
      o.count += 1;
      out.set(key, o);
    }
  }
  return out;
}

describe("who may read the report (AC5)", () => {
  it("sales, HR and teachers are refused before any query, with or without branches", async () => {
    for (const role of ["sales", "hr", "teacher"] as const)
      for (const branchIds of [ctx(role).branchIds.slice(0, 1), []])
        await inRollback(ctx(role), async (tx) => {
          await expect(report(tx, ctx(role), branchIds)).rejects.toBeInstanceOf(ForbiddenError);
        });
  });
  it("a branch manager naming a branch that is not theirs is refused", async () => {
    const bm = ctx("branch_manager");
    const other = [B1, B2].find((b) => !bm.branchIds.includes(b))!;
    await inRollback(bm, async (tx) => {
      await expect(report(tx, bm, [other])).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
  it("owner, branch manager and accountant read their branches; an empty list is an empty report", async () => {
    for (const role of ["owner", "branch_manager", "accountant"] as const)
      await inRollback(ctx(role), async (tx) => {
        const c = ctx(role);
        const r = await report(tx, c, c.branchIds);
        expect(r.rows.every((x) => x.branchId === null || c.branchIds.includes(x.branchId))).toBe(true);
        expect(r.rows.map((x) => x.month)).toContain("2026-02");
        expect((await report(tx, c, [])).rows).toEqual([]);
      });
  });
});

describe("cash collected per month, branch and method (AC1, AC4)", () => {
  it("equals the sum of the payment rows to the dong, voids out, a correction once, an import as 'other', tenant-local month edges", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await report(tx, ctx("owner"), [B1, B2]);
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B2);
      // 23:30 on 31 Jan and 00:30 on 1 Feb local time: the same UTC month would put both in January.
      await pay(tx, e1.enrolmentId, 1_000_001, "cash", "2026-01-31T23:30:00+07:00");
      await pay(tx, e1.enrolmentId, 2_000_002, "bank_transfer", "2026-02-01T00:30:00+07:00");
      await pay(tx, e1.enrolmentId, 300_003, "card", "2026-02-10T09:00:00+07:00");
      const voided = await pay(tx, e1.enrolmentId, 4_000_004, "cash", "2026-02-11T09:00:00+07:00");
      await tx.execute(sql`select * from app_void_payment(${voided}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      const wrong = await pay(tx, e2.enrolmentId, 500_000, "cash", "2026-02-12T09:00:00+07:00");
      await tx.execute(sql`select * from app_correct_payment(${wrong}::uuid, 'Nhập sai số tiền (mẫu)', 600_000::bigint, 'cash', '2026-03-02T09:00:00+07:00'::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
      const after = await report(tx, ctx("owner"), [B1, B2]);
      const d = (month: string, b: string, k: "collectedVnd") => cell(after, month, b)[k] - cell(before, month, b)[k];
      expect(d("2026-01", B1, "collectedVnd")).toBe(1_000_001);
      expect(d("2026-02", B1, "collectedVnd")).toBe(2_000_002 + 300_003);
      expect(cell(after, "2026-02", B1).byMethodVnd.bank_transfer - cell(before, "2026-02", B1).byMethodVnd.bank_transfer).toBe(2_000_002);
      expect(cell(after, "2026-02", B1).byMethodVnd.cash - cell(before, "2026-02", B1).byMethodVnd.cash).toBe(0);
      // The corrected payment leaves February and the replacement counts in March.
      expect(d("2026-02", B2, "collectedVnd")).toBe(0);
      expect(d("2026-03", B2, "collectedVnd")).toBe(600_000);
      // The independent oracle over every payment row (seed data included) agrees on each cell.
      const oracle = await oracleCash(tx, [B1, B2]);
      for (const row of after.rows) {
        if (row.branchId === null) continue;
        expect(row.collectedVnd).toBe(oracle.get(`${row.branchId}|${row.month}|*`)?.total ?? 0);
        expect(row.paymentCount).toBe(oracle.get(`${row.branchId}|${row.month}|*`)?.count ?? 0);
        for (const m of ["cash", "bank_transfer", "card", "other"] as const) expect(row.byMethodVnd[m]).toBe(oracle.get(`${row.branchId}|${row.month}|${m}`)?.total ?? 0);
      }
      // Combined = branches added up; the range total = the months added up.
      for (const month of ["2026-01", "2026-02", "2026-03"]) expect(cell(after, month, null).collectedVnd).toBe(cell(after, month, B1).collectedVnd + cell(after, month, B2).collectedVnd);
      expect(after.total.collectedVnd).toBe(after.rows.filter((r) => r.branchId === null).reduce((s, r) => s + r.collectedVnd, 0));
    });
  });

  it("an imported payment counts with its method, 'other' included", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await report(tx, ctx("owner"), [B1]);
      const e = await enrol(tx, B1);
      const [job] = await rows<{ id: string }>(tx, sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status) values (${A.id}, ${B1}, ${user("owner").id}, 'payments', 'imports/payments.xlsx', 'payments.xlsx', '{a}', 1, 'validated') returning id`);
      const [row] = await rows<{ id: string }>(tx, sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action) values (${A.id}, ${B1}, ${job.id}, 2, '{"amount": "1.500.000"}'::jsonb, 'valid', 'create') returning id`);
      await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
      await tx.execute(sql`select * from app_import_payment(${row.id}::uuid, ${e.enrolmentId}::uuid, 1500007::bigint, 'other', '2026-01-15T10:00:00+07:00'::timestamptz, null::text, 'PT-0001'::text)`);
      const after = await report(tx, ctx("owner"), [B1]);
      expect(cell(after, "2026-01", B1).byMethodVnd.other - cell(before, "2026-01", B1).byMethodVnd.other).toBe(1_500_007);
      expect(cell(after, "2026-01", B1).collectedVnd - cell(before, "2026-01", B1).collectedVnd).toBe(1_500_007);
    });
  });

  it("a branch manager and an accountant see only their branches, and the other center never appears", async () => {
    for (const role of ["branch_manager", "accountant"] as const)
      await inRollback(ctx(role), async (tx) => {
        const c = ctx(role);
        const mine = await report(tx, c, c.branchIds);
        const owner = await inRollback(ctx("owner"), (otx) => report(otx, ctx("owner"), c.branchIds));
        expect(mine.total.collectedVnd).toBe(owner.total.collectedVnd);
        // Naming both branches: the role's own are accepted or refused, never widened.
        for (const id of [B1, B2].filter((b) => !c.branchIds.includes(b))) await expect(report(tx, c, [id])).rejects.toBeInstanceOf(ForbiddenError);
      });
    // Center B's owner naming center A's branches is refused, and even with a widened permission
    // context (as if the check were skipped) row security returns nothing: no payment, refund, transfer or pause.
    await inRollback(ctx("owner", B), async (tx) => {
      await expect(getCashReport(tx, ctx("owner", B), { branchIds: [B1, B2], from: FROM, to: TO })).rejects.toBeInstanceOf(ForbiddenError);
      const widened = { ...ctx("owner", B), branchIds: [B1, B2] };
      const r = await getCashReport(tx, widened, { branchIds: [B1, B2], from: FROM, to: TO });
      expect(r.total.paymentCount + r.total.refundCount + r.total.transferInCount + r.total.transferOutCount + r.total.pausesStarted).toBe(0);
      expect(r.details.refunds.length + r.details.transfers.length + r.details.pauses.length).toBe(0);
    });
    await inRollback(ctx("owner"), async (tx) => {
      const bIds = B.branches.map((b) => b.id);
      await expect(getCashReport(tx, ctx("owner"), { branchIds: bIds, from: FROM, to: TO })).rejects.toBeInstanceOf(ForbiddenError);
      const r = await getCashReport(tx, { ...ctx("owner"), branchIds: bIds }, { branchIds: bIds, from: FROM, to: TO });
      expect(r.total.paymentCount + r.total.refundCount + r.total.transferInCount + r.total.transferOutCount + r.total.pausesStarted).toBe(0);
    });
  });
});

describe("refunds, transfers and pauses (AC2)", () => {
  it("counts approved refunds by the day the money went back, not requested ones, with the list behind them", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await report(tx, ctx("owner"), [B1, B2]);
      const e = await enrol(tx, B1);
      await pay(tx, e.enrolmentId, 5_000_000, "cash", "2026-01-12T09:00:00+07:00");
      // One request waits for approval (not counted)...
      await setSetting(tx, "refunds.approval_required", true);
      await tx.execute(sql`select * from app_request_refund(${e.enrolmentId}::uuid, 700000::bigint, 0::bigint, null::integer, false, '2026-02-20'::date, 'Gia đình đổi lịch (mẫu)', 'cash', null::timestamptz, ${randomUUID()}::uuid)`);
      const waiting = await report(tx, ctx("owner"), [B1, B2]);
      expect(waiting.total.refundVnd).toBe(before.total.refundVnd);
      // ...and one is recorded at once, paid 00:20 local on 1 March (still February in UTC).
      await setSetting(tx, "refunds.approval_required", false);
      await tx.execute(sql`select * from app_request_refund(${e.enrolmentId}::uuid, 1000003::bigint, 0::bigint, null::integer, false, '2026-02-25'::date, 'Gia đình chuyển nhà (mẫu)', 'bank_transfer', '2026-03-01T00:20:00+07:00'::timestamptz, ${randomUUID()}::uuid)`);
      const after = await report(tx, ctx("owner"), [B1, B2]);
      expect(cell(after, "2026-03", B1).refundVnd - cell(before, "2026-03", B1).refundVnd).toBe(1_000_003);
      expect(cell(after, "2026-03", B1).refundCount - cell(before, "2026-03", B1).refundCount).toBe(1);
      expect(cell(after, "2026-02", B1).refundVnd).toBe(cell(before, "2026-02", B1).refundVnd);
      expect(cell(after, "2026-03", B1).netVnd).toBe(cell(after, "2026-03", B1).collectedVnd - cell(after, "2026-03", B1).refundVnd);
      const listed = after.details.refunds.find((r) => r.studentCode === e.code)!;
      expect(listed).toMatchObject({ amountVnd: 1_000_003, paidOn: "2026-03-01", effectiveOn: "2026-02-25", method: "bank_transfer", branchId: B1 });
      expect(after.details.refunds.filter((r) => r.studentCode === e.code)).toHaveLength(1);
      // The refund list adds up to the month cells (nothing cut in this data).
      expect(after.details.truncated.refunds).toBe(false);
      expect(after.details.refunds.reduce((s, r) => s + r.amountVnd, 0)).toBe(after.total.refundVnd);
    });
  });

  it("shows carried money on each side and branch, never as cash", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await report(tx, ctx("owner"), [B1, B2]);
      const e = await enrol(tx, B1);
      await pay(tx, e.enrolmentId, 6_000_000, "cash", "2026-01-12T09:00:00+07:00");
      const afterPay = await report(tx, ctx("owner"), [B1, B2]);
      await tx.execute(sql`select * from app_transfer_enrolment(${e.enrolmentId}::uuid, ${STARTERS.id}::uuid, ${B2}::uuid, '2026-02-05'::date,
            '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`);
      const after = await report(tx, ctx("owner"), [B1, B2]);
      expect(cell(after, "2026-02", B1).transferOutVnd - cell(before, "2026-02", B1).transferOutVnd).toBe(2_000_000);
      expect(cell(after, "2026-02", B1).transferOutCount - cell(before, "2026-02", B1).transferOutCount).toBe(1);
      expect(cell(after, "2026-02", B2).transferInVnd - cell(before, "2026-02", B2).transferInVnd).toBe(2_000_000);
      expect(cell(after, "2026-02", null).transferOutVnd - cell(before, "2026-02", null).transferOutVnd).toBe(2_000_000);
      // Cash collected did not move with the transfer.
      expect(after.total.collectedVnd).toBe(afterPay.total.collectedVnd);
      const out = after.details.transfers.filter((t) => t.studentCode === e.code);
      expect(out.map((t) => `${t.direction}/${t.kind}/${t.branchId}`).sort()).toEqual([`in/branch/${B2}`, `out/branch/${B1}`]);
    });
  });

  it("counts pauses not cancelled: started, ended and active by month, and lists them", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await report(tx, ctx("owner"), [B1]);
      const e = await enrol(tx, B1);
      const insert = async (from: string, to: string, status: "active" | "cancelled" = "active") => {
        const [p] = await rows<{ id: string; version: number }>(tx, sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason) values (${A.id}, ${B1}, ${e.enrolmentId}, ${from}::date, ${to}::date, 'Gia đình đi xa (mẫu)') returning id, version`);
        if (status === "cancelled") await updatePause(tx, { id: p.id, enrolmentId: e.enrolmentId, branchId: B1, version: p.version, change: { cancel: true } });
      };
      await insert("2026-01-06", "2026-01-10");
      await insert("2026-02-01", "2026-02-28");
      await insert("2026-03-05", "2026-03-20", "cancelled");
      const after = await report(tx, ctx("owner"), [B1]);
      const delta = (month: string, k: "pausesStarted" | "pausesEnded" | "pausesActive") => (cell(after, month, B1)[k] ?? 0) - (cell(before, month, B1)[k] ?? 0);
      expect([delta("2026-01", "pausesStarted"), delta("2026-01", "pausesEnded"), delta("2026-01", "pausesActive")]).toEqual([1, 1, 1]);
      expect([delta("2026-02", "pausesStarted"), delta("2026-02", "pausesEnded"), delta("2026-02", "pausesActive")]).toEqual([1, 1, 1]);
      expect([delta("2026-03", "pausesStarted"), delta("2026-03", "pausesEnded"), delta("2026-03", "pausesActive")]).toEqual([0, 0, 0]);
      expect(after.total.pausesActive).toBeNull();
      expect(after.details.pauses.filter((p) => p.studentCode === e.code).map((p) => p.startsOn).sort()).toEqual(["2026-01-06", "2026-02-01"]);
    });
  });
});

describe("Excel export (AC3)", () => {
  it("builds the file with the page's totals and writes one finance_report.exported entry per branch with the report and months, no amounts", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const c = ctx("accountant");
      const file = await buildCashFile(tx, c, { branchIds: c.branchIds, from: FROM, to: TO }, labels, undefined, new Date("2026-12-07T10:00:00Z"));
      const page = await report(tx, c, c.branchIds);
      const entries = await rows<{ branch_id: string; data: Record<string, unknown> }>(tx, sql`select branch_id::text as branch_id, data from audit_log where action = 'finance_report.exported' order by branch_id`);
      return { file, entries, branchIds: c.branchIds, page };
    });
    expect(r.file.fileName).toBe("thu-tien-2026-01-2026-03-20261207.xlsx");
    expect(r.entries.map((e) => e.branch_id)).toEqual([...r.branchIds].sort());
    for (const e of r.entries) {
      expect(e.data).toMatchObject({ report: "cash_collected", month: FROM, toMonth: TO, truncated: false, branchCount: r.branchIds.length });
      expect(Object.keys(e.data).some((k) => /vnd/i.test(k))).toBe(false);
    }
    const files = unzipSync(r.file.bytes);
    const text = strFromU8(files["xl/sharedStrings.xml"]);
    for (const s of ["Tiền mặt", "Thu sau hoàn", "Tổng cộng"]) expect(text).toContain(s);
    expect(strFromU8(files["xl/workbook.xml"])).toContain("Thu tiền theo tháng");
    // The summary sheet's total cell is the page's total, to the dong.
    const sheet1 = strFromU8(files["xl/worksheets/sheet1.xml"]);
    expect(sheet1).toContain(`<v>${r.page.total.collectedVnd}</v>`);
  });
  it("is refused for sales and HR and writes nothing", async () => {
    for (const role of ["sales", "hr", "teacher"] as const)
      await inRollback(ctx(role), async (tx) => {
        const c = ctx(role);
        await expect(buildCashFile(tx, c, { branchIds: c.branchIds, from: FROM, to: TO }, labels)).rejects.toBeInstanceOf(ForbiddenError);
        await setRequestContext(tx, ctx("owner"));
        expect((await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'finance_report.exported' and data->>'report' = 'cash_collected'`))[0].n).toBe(0);
      });
  });
});

describe("getCashTotals (the previous-period read)", () => {
  it("refuses the same roles and branches as getCashReport, before any query", async () => {
    for (const role of ["sales", "hr", "teacher"] as const)
      for (const branchIds of [[B1], []]) await inRollback(ctx(role), async (tx) => expect(getCashTotals(tx, ctx(role), { branchIds, from: FROM, to: TO })).rejects.toBeInstanceOf(ForbiddenError));
    const bm = ctx("branch_manager");
    const other = [B1, B2].find((b) => !bm.branchIds.includes(b))!;
    await inRollback(bm, async (tx) => expect(getCashTotals(tx, bm, { branchIds: [other], from: FROM, to: TO })).rejects.toBeInstanceOf(ForbiddenError));
    await inRollback(ctx("owner", B), async (tx) => expect(getCashTotals(tx, ctx("owner", B), { branchIds: [B1, B2], from: FROM, to: TO })).rejects.toBeInstanceOf(ForbiddenError));
  });
  it("matches the totals of getCashReport for each role over its own branches", async () => {
    for (const role of ["owner", "accountant", "branch_manager"] as const) {
      const c = ctx(role);
      await inRollback(c, async (tx) => {
        // Some money in range, so the comparison is not zero against zero.
        if (role === "owner") await pay(tx, (await enrol(tx, B1)).enrolmentId, 1_234_000, "bank_transfer", "2026-02-10T03:00:00Z");
        const full = await getCashReport(tx, c, { branchIds: c.branchIds, from: FROM, to: TO });
        if (role === "owner") expect(full.total.collectedVnd).toBeGreaterThanOrEqual(1_234_000);
        const totals = await getCashTotals(tx, c, { branchIds: c.branchIds, from: FROM, to: TO });
        expect(totals).toEqual({ from: FROM, to: TO, total: full.total });
      });
    }
  });
});

// A payment committed while a report is being read (#594). The report reads its totals and its
// course breakdown in separate statements; under READ COMMITTED the second sees the new payment and
// the first does not. Under one REPEATABLE READ snapshot both agree. The payment is committed (a
// second connection), in a month no other case reads, with fake data.
describe("cash report under a concurrent payment (#594)", () => {
  const MONTH = "2025-06";
  const owner = ctx("owner");
  const q = { branchIds: [B1], from: MONTH, to: MONTH };
  const committedStudents: string[] = [];
  let counters: { branch_id: string; year: number; next_number: number }[] = [];
  const ownerSql = () => postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  const FORCED = ["commission_accrual_job", "receipt", "payment", "receipt_counter", "enrolment_price", "enrolment", "student"];

  beforeAll(async () => {
    // Read through the app role in tenant context: the owner role has FORCE RLS and no tenant, so it would see no rows.
    counters = await withTenant(
      owner,
      async (tx) => (await rows<{ branch_id: string; year: number; next_number: number }>(tx, sql`select branch_id::text as branch_id, year, next_number from receipt_counter where tenant_id = ${A.id}`)).map((x) => ({ branch_id: x.branch_id, year: Number(x.year), next_number: Number(x.next_number) })),
      app.db,
    );
    expect(counters.length).toBeGreaterThan(0);
  });

  /** Removes every row the committed payments created, then puts the receipt counters back as they were. */
  afterAll(async () => {
    const s = ownerSql();
    try {
      await s.begin(async (tx) => {
        for (const t of FORCED) await tx.unsafe(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
        if (committedStudents.length > 0) {
          const ids = committedStudents;
          const enr = (await tx`select id from enrolment where student_id in ${tx(ids)}`).map((x) => x.id as string);
          const pay = enr.length ? (await tx`select id from payment where enrolment_id in ${tx(enr)}`).map((x) => x.id as string) : [];
          if (pay.length > 0) {
            await tx`delete from commission_accrual_job where payment_id in ${tx(pay)}`;
            await tx`delete from receipt where payment_id in ${tx(pay)}`;
            await tx`delete from payment where id in ${tx(pay)}`;
          }
          if (enr.length > 0) {
            await tx`delete from enrolment_price where enrolment_id in ${tx(enr)}`;
            await tx`delete from enrolment where id in ${tx(enr)}`;
          }
          await tx`delete from student where id in ${tx(ids)}`;
        }
        const keep = counters.map((c) => `('${c.branch_id}'::uuid, ${c.year})`);
        await tx.unsafe(`delete from receipt_counter where tenant_id = '${A.id}' ${keep.length ? `and (branch_id, year) not in (${keep.join(",")})` : ""}`);
        for (const c of counters) await tx`update receipt_counter set next_number = ${c.next_number} where tenant_id = ${A.id} and branch_id = ${c.branch_id} and year = ${c.year}`;
        for (const t of FORCED) await tx.unsafe(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
      });
    } finally {
      await s.end({ timeout: 5 });
    }
  });

  const bySum = (r: { byCourse: { amountVnd: number }[] }) => r.byCourse.reduce((n, c) => n + c.amountVnd, 0);

  async function commitPayment(amount: number, at: string) {
    await withTenant(
      owner,
      async (tx) => {
        const e = await enrol(tx, B1);
        committedStudents.push(e.studentId);
        await pay(tx, e.enrolmentId, amount, "cash", at);
      },
      app.db,
    );
  }

  /** Totals first, then (after `between` committed a payment) the report with its breakdown. */
  async function readWithPaymentBetween(run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>) {
    return run(async (tx) => {
      const first = await getCashTotals(tx, owner, q);
      await commitPayment(3_000_000, "2025-06-10T09:00:00+07:00");
      const report = await getCashReport(tx, owner, q);
      return { totals: first.total.collectedVnd, reportTotal: report.total.collectedVnd, breakdown: bySum(report) };
    });
  }

  it("with a snapshot the totals and the breakdown agree, and the new payment shows on the next read", async () => {
    await commitPayment(1_000_000, "2025-06-05T09:00:00+07:00");
    const out = await readWithPaymentBetween((fn) => withTenantSnapshot(owner, fn, app.db));
    expect(out.reportTotal).toBe(out.totals);
    expect(out.breakdown).toBe(out.totals);
    const after = await withTenantSnapshot(owner, (tx) => getCashReport(tx, owner, q), app.db);
    expect(after.total.collectedVnd).toBe(out.totals + 3_000_000);
    expect(bySum(after)).toBe(after.total.collectedVnd);
  });

  it("without one (READ COMMITTED) the two reads differ, so the test is meaningful", async () => {
    const out = await readWithPaymentBetween((fn) => withTenant(owner, fn, app.db));
    expect(out.reportTotal).toBe(out.totals + 3_000_000);
    expect(out.totals).not.toBe(out.breakdown);
  });

  it("the write variant is REPEATABLE READ, read write, in the caller's context, and the same snapshot holds", async () => {
    // The export commits its audit row, so the transaction is rolled back at the end to leave no finance_report.exported row behind.
    let out: { iso: string; ro: string; tenant: string; first: number; again: number; bytes: Uint8Array; entries: { branch_id: string; data: Record<string, unknown> }[] } | undefined;
    await withTenantSnapshotWrite(
      owner,
      async (tx) => {
        const [r] = await rows<{ iso: string; ro: string; tenant: string }>(tx, sql`select current_setting('transaction_isolation') as iso, current_setting('transaction_read_only') as ro, app_current_tenant_id()::text as tenant`);
        const first = await getCashTotals(tx, owner, q);
        await commitPayment(2_000_000, "2025-06-12T09:00:00+07:00");
        const again = await getCashTotals(tx, owner, q);
        const file = await buildCashFile(tx, owner, q, labels);
        const entries = await rows<{ branch_id: string; data: Record<string, unknown> }>(tx, sql`select branch_id::text as branch_id, data from audit_log where action = 'finance_report.exported' and data->>'report' = 'cash_collected' and data->>'month' = ${MONTH} and branch_id = ${B1}`);
        out = { ...r, first: first.total.collectedVnd, again: again.total.collectedVnd, bytes: file.bytes, entries };
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    expect(out).toBeDefined();
    const o = out!;
    expect(o).toMatchObject({ iso: "repeatable read", ro: "off", tenant: A.id });
    // A second read after the concurrent payment still returns the snapshot's figure.
    expect(o.again).toBe(o.first);
    // The file holds the snapshot's figure (taken before the payment that committed meanwhile), to the dong.
    const sheet1 = strFromU8(unzipSync(o.bytes)["xl/worksheets/sheet1.xml"]);
    expect(sheet1).toContain(`<v>${o.first}</v>`);
    expect(sheet1).not.toContain(`<v>${o.first + 2_000_000}</v>`);
    // The export's audit row was written in the same write transaction, and it carries no amounts.
    expect(o.entries).toHaveLength(1);
    expect(o.entries[0].data).toMatchObject({ report: "cash_collected", month: MONTH, toMonth: MONTH });
    expect(Object.keys(o.entries[0].data).some((k) => /vnd/i.test(k))).toBe(false);
  });
});
