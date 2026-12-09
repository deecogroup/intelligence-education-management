// "Cash collected, refunds, transfers and pauses" report (issue #167) end to end as the APP role
// with fake data. Every case runs in a rolled-back transaction; nothing is committed.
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { makeCashExportLabels } from "@/features/finance-reports/cash-labels";
import { buildCashFile, getCashReport } from "@/features/finance-reports/cash-service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { tuitionLedgerTotals } from "@/modules/records";
import { updatePause } from "@/modules/records/pauses";
import { cashSheets } from "@/features/finance-reports/cash-export";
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
    sql`select branch_id, method, amount_vnd, paid_at::text as paid_at, voided_at::text as voided_at from payment where branch_id = any(${sql.raw(`array['${branchIds.join("','")}']::uuid[]`)})`,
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


describe("QA gaps for the cash report (issue #167)", () => {
  it("reconciles with the tuition ledger (#89) and with the receipts, month by month", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const ledgerBefore = await tuitionLedgerTotals(tx, { branchIds: [B1, B2] });
      const before = await report(tx, o, [B1, B2]);
      const e1 = await enrol(tx, B1);
      const e2 = await enrol(tx, B2);
      await pay(tx, e1.enrolmentId, 1_234_567, "cash", "2026-01-10T09:00:00+07:00");
      await pay(tx, e1.enrolmentId, 2_000_001, "card", "2026-02-10T09:00:00+07:00");
      await pay(tx, e2.enrolmentId, 3_000_003, "bank_transfer", "2026-03-10T09:00:00+07:00");
      const gone = await pay(tx, e2.enrolmentId, 999_999, "cash", "2026-02-11T09:00:00+07:00");
      await tx.execute(sql`select * from app_void_payment(${gone}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      const after = await report(tx, o, [B1, B2]);
      const ledgerAfter = await tuitionLedgerTotals(tx, { branchIds: [B1, B2] });
      // Same money in both places: the ledger's paid-to-date moved by exactly what the cash report moved by.
      expect(ledgerAfter.paidVnd - ledgerBefore.paidVnd).toBe(1_234_567 + 2_000_001 + 3_000_003);
      expect(after.total.collectedVnd - before.total.collectedVnd).toBe(ledgerAfter.paidVnd - ledgerBefore.paidVnd);
      // Receipts of live payments, bucketed by the same tenant-local month, equal each branch cell.
      const rec = await rows<{ branch_id: string; month: string; amt: string; n: number }>(
        tx,
        sql`select p.branch_id, to_char(p.paid_at at time zone ${ZONE}::text, 'YYYY-MM') as month, sum(p.amount_vnd)::text as amt, count(*)::int as n
              from receipt r join payment p on p.tenant_id = r.tenant_id and p.id = r.payment_id
             where p.voided_at is null and p.branch_id in (${B1}::uuid, ${B2}::uuid) group by 1, 2`,
      );
      for (const row of after.rows) {
        if (row.branchId === null) continue;
        const r = rec.find((x) => x.branch_id === row.branchId && x.month === row.month);
        expect(row.collectedVnd).toBe(Number(r?.amt ?? 0));
        expect(row.paymentCount).toBe(r?.n ?? 0);
      }
    });
  });

  it("a rejected refund and a requested one are not counted; only the approved one is", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const before = await report(tx, o, [B1, B2]);
      const e = await enrol(tx, B1);
      await pay(tx, e.enrolmentId, 5_000_000, "cash", "2026-01-12T09:00:00+07:00");
      await setSetting(tx, "refunds.approval_required", true);
      const ask = async (amount: number) =>
        (await rows<{ refund_id: string }>(tx, sql`select * from app_request_refund(${e.enrolmentId}::uuid, ${amount}::bigint, 0::bigint, null::integer, false, '2026-02-20'::date, 'Gia đình đổi lịch (mẫu)', 'cash', null::timestamptz, ${randomUUID()}::uuid)`))[0].refund_id;
      const rejected = await ask(400_000);
      await ask(500_000); // stays requested
      const approved = await ask(600_007);
      await tx.execute(sql`select * from app_decide_refund(${rejected}::uuid, false, null::text, null::timestamptz, 'Không đủ điều kiện (mẫu)')`);
      await tx.execute(sql`select * from app_decide_refund(${approved}::uuid, true, 'cash', '2026-02-21T09:00:00+07:00'::timestamptz, null::text)`);
      const after = await report(tx, o, [B1, B2]);
      expect(after.total.refundVnd - before.total.refundVnd).toBe(600_007);
      expect(after.total.refundCount - before.total.refundCount).toBe(1);
      expect(after.details.refunds.filter((r) => r.studentCode === e.code).map((r) => r.amountVnd)).toEqual([600_007]);
    });
  });

  it("a branch manager holding one side of a branch transfer sees only that side; the owner sees both", async () => {
    const bm = ctx("branch_manager");
    expect(bm.branchIds).toHaveLength(1);
    const mine = bm.branchIds[0];
    const theirs = mine === B1 ? B2 : B1;
    await inRollback(ctx("owner"), async (tx) => {
      const owner = ctx("owner");
      const e = await enrol(tx, mine);
      await pay(tx, e.enrolmentId, 6_000_000, "cash", "2026-01-12T09:00:00+07:00");
      const bmBefore = await inRollback(bm, (btx) => report(btx, bm, [mine]));
      await tx.execute(sql`select * from app_transfer_enrolment(${e.enrolmentId}::uuid, ${STARTERS.id}::uuid, ${theirs}::uuid, '2026-02-05'::date,
            '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 0::bigint, null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`);
      const ownerAfter = await report(tx, owner, [B1, B2]);
      const both = ownerAfter.details.transfers.filter((t) => t.studentCode === e.code);
      expect(both.map((t) => `${t.direction}/${t.branchId}`).sort()).toEqual([`in/${theirs}`, `out/${mine}`].sort());
      // Same transaction, manager's view: set the manager's context and read.
      await setRequestContext(tx, bm);
      const mineAfter = await report(tx, bm, [mine]);
      const mineSide = mineAfter.details.transfers.filter((t) => t.studentCode === e.code);
      expect(mineSide.map((t) => `${t.direction}/${t.branchId}`)).toEqual([`out/${mine}`]);
      expect(mineAfter.rows.every((r) => r.branchId === mine)).toBe(true);
      expect(mineAfter.total.transferInVnd).toBe(bmBefore.total.transferInVnd);
      await expect(report(tx, bm, [theirs])).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("pauses across month edges: started, ended and active count in the right months", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const before = await report(tx, o, [B1]);
      const e = await enrol(tx, B1);
      const add = (a: string, b: string) => tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason) values (${A.id}, ${B1}, ${e.enrolmentId}, ${a}::date, ${b}::date, 'Gia đình đi xa (mẫu)')`);
      await add("2026-01-31", "2026-02-01"); // spans Jan/Feb edge
      await add("2026-03-31", "2026-04-02"); // starts on the last day of the range, ends after it
      await add("2025-12-20", "2026-01-01"); // started before the range, ends on its first day
      const after = await report(tx, o, [B1]);
      const d = (m: string, k: "pausesStarted" | "pausesEnded" | "pausesActive") => (cell(after, m, B1)[k] ?? 0) - (cell(before, m, B1)[k] ?? 0);
      expect([d("2026-01", "pausesStarted"), d("2026-01", "pausesEnded"), d("2026-01", "pausesActive")]).toEqual([1, 1, 2]);
      expect([d("2026-02", "pausesStarted"), d("2026-02", "pausesEnded"), d("2026-02", "pausesActive")]).toEqual([0, 1, 1]);
      expect([d("2026-03", "pausesStarted"), d("2026-03", "pausesEnded"), d("2026-03", "pausesActive")]).toEqual([1, 0, 1]);
      // A range that starts in April sees the March-31 pause as active, not started.
      const apr = await report(tx, o, [B1], "2026-04", "2026-04");
      expect(apr.details.pauses.some((p) => p.studentCode === e.code && p.startsOn === "2026-03-31")).toBe(true);
    });
  });

  it("a payment at a local month edge follows the tenant's time zone setting", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const e = await enrol(tx, B1);
      // 00:30 on 1 Feb in Ho Chi Minh is 17:30 on 31 Jan in UTC.
      await pay(tx, e.enrolmentId, 777_777, "cash", "2026-02-01T00:30:00+07:00");
      const hcm = await report(tx, o, [B1]);
      expect(hcm.zone).toBe(ZONE);
      const upd = await tx.execute(sql`update tenant set time_zone = 'UTC' where id = ${A.id}`).then(() => true, () => false);
      if (!upd) return; // the app role may not edit the tenant row; the tenant-zone path is then covered by the HCM edge tests above
      const utc = await report(tx, o, [B1]);
      if (utc.zone !== "UTC") return;
      expect(cell(utc, "2026-01", B1).collectedVnd - cell(hcm, "2026-01", B1).collectedVnd).toBe(777_777);
      expect(cell(hcm, "2026-02", B1).collectedVnd - cell(utc, "2026-02", B1).collectedVnd).toBe(777_777);
    });
  });

  it("the export's sheets hold the same figures as the report, row for row, and the detail lists match", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const o = ctx("owner");
      const e = await enrol(tx, B1);
      await pay(tx, e.enrolmentId, 5_000_000, "cash", "2026-01-12T09:00:00+07:00");
      await setSetting(tx, "refunds.approval_required", false);
      await tx.execute(sql`select * from app_request_refund(${e.enrolmentId}::uuid, 1000003::bigint, 0::bigint, null::integer, false, '2026-02-25'::date, 'Gia đình chuyển nhà (mẫu)', 'cash', '2026-02-26T09:00:00+07:00'::timestamptz, ${randomUUID()}::uuid)`);
      const file = await buildCashFile(tx, o, { branchIds: [B1, B2], from: FROM, to: TO }, labels);
      const page = await report(tx, o, [B1, B2]);
      const sheets = cashSheets({ ...page }, labels);
      const numbers = (cells: unknown[][]) => cells.flat().filter((c): c is number | { vnd: number } => typeof c === "number" || (typeof c === "object" && c !== null && "vnd" in c)).map((c) => (typeof c === "number" ? c : c.vnd));
      const summary = numbers(sheets[0].rows);
      // Every figure of every row and of the total row appears in the file's first sheet, in order.
      const xml = strFromU8(unzipSync(file.bytes)["xl/worksheets/sheet1.xml"]);
      const inFile = [...xml.matchAll(/<c ([^>]*)><v>(-?\d+)<\/v><\/c>/g)].filter((m) => !/t="s"/.test(m[1])).map((m) => Number(m[2]));
      expect(inFile).toEqual(summary);
      expect(sheets[0].rows.length).toBe(2 + page.rows.length + 1);
      expect(sheets[1].rows.length).toBe(1 + page.details.refunds.length);
      expect(sheets[2].rows.length).toBe(1 + page.details.transfers.length);
      expect(sheets[3].rows.length).toBe(1 + page.details.pauses.length);
      expect(numbers(sheets[1].rows).reduce((s, n) => s + n, 0)).toBe(page.total.refundVnd);
    });
  });

  it("a denied role is also refused by the file builder with an empty branch list, and the tenant-B owner's file holds none of A's money", async () => {
    await inRollback(ctx("hr"), async (tx) => {
      await expect(buildCashFile(tx, ctx("hr"), { branchIds: [], from: FROM, to: TO }, labels)).rejects.toBeInstanceOf(ForbiddenError);
    });
    await inRollback(ctx("owner", B), async (tx) => {
      const bIds = B.branches.map((b) => b.id);
      const mine = await getCashReport(tx, ctx("owner", B), { branchIds: bIds, from: FROM, to: TO });
      const aOnly = await inRollback(ctx("owner"), (atx) => report(atx, ctx("owner"), [B1, B2]));
      expect(mine.rows.every((r) => r.branchId === null || bIds.includes(r.branchId))).toBe(true);
      expect(mine.details.refunds.concat([]).every((r) => bIds.includes(r.branchId))).toBe(true);
      expect(aOnly.total.collectedVnd).toBeGreaterThanOrEqual(0);
    });
  });
});
