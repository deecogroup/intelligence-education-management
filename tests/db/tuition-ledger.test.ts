// Tuition ledger (issue #89, migration 0044), against the seeded database as the APP role (iem_app).
// Every test runs in a rolled-back transaction.
// * AC1: one row per enrolment with agreed price, paid (voided excluded), balance (negative =
//   credit), status and the next due date by the allocation rule (app_payment_allocation).
// * AC2: filters (branch, tuition status, enrolment status, course, salesperson, next-due range)
//   and totals of the filtered set.
// * AC4: ledger.exported audit entries, one per exported branch (filter and the branch's row count
//   only), restricted as tuition and by branch; export cap.
// * AC5: "all branches" = only the caller's branches.
// * AC6: HR and teacher read zero rows and zero totals; another tenant reads nothing of this one.
// Also: keyset paging, input validation, the refactored app_tuition_status / app_payment_allocation.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import {
  exportTuitionLedger,
  listTuitionLedger,
  recordLedgerExport,
  tuitionLedgerTotals,
  type TuitionLedgerRow,
} from "@/modules/records/ledger";
import { decodeTuitionLedgerCursor, TUITION_LEDGER_EXPORT_MAX, type TuitionLedgerFilter } from "@/modules/records/ledger-params";
import { type SeedEnrolment, SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { enrolmentsAfterMoves } from "./seed-moves";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userId = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds = [B1, B2]): RequestContext => ({ tenantId: A.id, userId: userId(role), role, branchIds });
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
/** The seed's enrolments, plus those its branch transfers created (#273; tests/db/seed-moves.ts). */
let E_ALL: SeedEnrolment[] = [];
let E_ALL_B: SeedEnrolment[] = [];
const BOTH: TuitionLedgerFilter = { branchIds: [B1, B2] };

let app: { db: Db; close: () => Promise<void> };
beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  E_ALL = await enrolmentsAfterMoves(A);
  E_ALL_B = await enrolmentsAfterMoves(B);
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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { cause?: { code?: string; constraint_name?: string }; code?: string; constraint_name?: string };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name };
  }
  throw new Error("expected the statement to fail");
}
const record = (enrolmentId: string, amount: number, allow = false) =>
  sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
               ${new Date(Date.now() - 60_000).toISOString()}::timestamptz, null::text, ${allow}::boolean, ${crypto.randomUUID()}::uuid)`;

/** Every row of the filter, by walking pages of `size`. */
async function all(tx: Tx, f: TuitionLedgerFilter, size = 200): Promise<TuitionLedgerRow[]> {
  const out: TuitionLedgerRow[] = [];
  let cursor = null;
  for (let i = 0; i < 100; i++) {
    const page = await listTuitionLedger(tx, f, cursor, size);
    out.push(...page.items);
    if (!page.nextCursor) return out;
    cursor = decodeTuitionLedgerCursor(page.nextCursor);
  }
  throw new Error("paging did not end");
}
const ids = (r: TuitionLedgerRow[]) => r.map((x) => x.enrolmentId).sort();

describe("rows (AC1)", () => {
  it("lists every enrolment of the caller's branches with the app_tuition_status figures and the allocation's next due date", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const list = await all(tx, BOTH);
      const status = await rows<{ enrolment_id: string; agreed_price_vnd: string | null; paid_vnd: string; balance_vnd: string | null; status: string }>(
        tx,
        sql`select * from app_tuition_status(array(select id from enrolment))`,
      );
      const alloc = await rows<{ enrolment_id: string; due_date: string; amount_vnd: string; paid_vnd: string; status: string }>(
        tx,
        sql`select enrolment_id, due_date::text as due_date, amount_vnd, paid_vnd, status from app_payment_allocation(array(select id from enrolment))`,
      );
      return { list, status, alloc };
    });
    expect(ids(r.list)).toEqual(E_ALL.map((e) => e.id).sort());
    for (const row of r.list) {
      const s = r.status.find((x) => x.enrolment_id === row.enrolmentId)!;
      expect(row).toMatchObject({
        agreedPriceVnd: s.agreed_price_vnd === null ? null : Number(s.agreed_price_vnd),
        paidVnd: Number(s.paid_vnd),
        balanceVnd: s.balance_vnd === null ? null : Number(s.balance_vnd),
        status: s.status,
      });
      const open = r.alloc.find((a) => a.enrolment_id === row.enrolmentId && a.status !== "paid");
      expect(row.nextDueDate).toBe(open?.due_date ?? null);
      expect(row.nextDueVnd).toBe(open ? Number(open.amount_vnd) - Number(open.paid_vnd) : null);
      const seed = E_ALL.find((e) => e.id === row.enrolmentId)!;
      expect(row).toMatchObject({ branchId: seed.branchId, courseId: seed.courseId, studentId: seed.studentId, salespersonId: seed.salespersonUserId });
      expect(row.studentName).toMatch(/\S/);
      expect(row.studentCode).toMatch(/^HV/);
      expect(row.courseName).toMatch(/\S/);
      expect(row.branchName).toMatch(/\S/);
      expect(row.salespersonName === null).toBe(seed.salespersonUserId === null);
    }
    // The seeded paid enrolment: first instalment paid, so the second is next.
    const seeded = r.list.find((x) => x.enrolmentId === PAY1.enrolmentId)!;
    expect(seeded).toMatchObject({ status: "partly_paid", nextDueDate: PAY1.instalments[1].dueDate, nextDueVnd: PAY1.instalments[1].amountVnd });
  });

  it("orders by folded student name, then student, then enrolment; keyset pages of 1 to 3 give the same list", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => ({ big: await all(tx, BOTH), one: await all(tx, BOTH, 1), three: await all(tx, BOTH, 3) }));
    expect(r.one.map((x) => x.enrolmentId)).toEqual(r.big.map((x) => x.enrolmentId));
    expect(r.three.map((x) => x.enrolmentId)).toEqual(r.big.map((x) => x.enrolmentId));
    expect(new Set(r.big.map((x) => x.enrolmentId)).size).toBe(r.big.length);
    const keys = await inRollback(ctx("owner"), (tx) =>
      rows<{ k: string }>(tx, sql`select app_fold_text(s.full_name) as k from enrolment e join student s on s.id = e.student_id`),
    );
    const sorted = keys.map((k) => k.k).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const folded = await inRollback(ctx("owner"), (tx) =>
      rows<{ sort_name: string }>(tx, sql`select sort_name from app_tuition_ledger(array[${B1}, ${B2}]::uuid[], null, null, null, null, null, null, null, null, null, 100)`),
    );
    expect(folded.map((x) => x.sort_name)).toEqual(sorted);
  });

  it("a voided payment leaves paid, balance and the next due date; an overpayment shows as credit with status paid", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId} and voided_at is null`);
      await tx.execute(sql`select * from app_void_payment(${p.id}::uuid, 'Nhập sai')`);
      const voided = (await listTuitionLedger(tx, { branchIds: [B1] }, null, 200)).items.find((x) => x.enrolmentId === PAY1.enrolmentId)!;
      const price = E_ALL.find((e) => e.id === PAY1.enrolmentId)!.agreedPriceVnd;
      await tx.execute(record(PAY1.enrolmentId, price + 150_000, true));
      const credit = (await listTuitionLedger(tx, { branchIds: [B1] }, null, 200)).items.find((x) => x.enrolmentId === PAY1.enrolmentId)!;
      const totals = await tuitionLedgerTotals(tx, { branchIds: [B1], statuses: ["paid"] });
      return { voided, credit, totals };
    });
    expect(r.voided).toMatchObject({ paidVnd: 0, status: "unpaid", nextDueDate: PAY1.instalments[0].dueDate, nextDueVnd: PAY1.instalments[0].amountVnd });
    expect(r.voided.balanceVnd).toBe(r.voided.agreedPriceVnd);
    expect(r.credit).toMatchObject({ status: "paid", balanceVnd: -150_000, nextDueDate: null, nextDueVnd: null });
    // Also paid: the enrolment a seeded branch transfer (#273) left at branch 1, its price released in full.
    const released = A.records.week4.moves.filter((m) => m.fromBranchId === B1).length;
    expect(r.totals).toMatchObject({ rowCount: 1 + released, creditVnd: 150_000, outstandingVnd: 0, balanceVnd: -150_000 });
  });

  it("an enrolment without a price is no_price with NULL price, balance and next due date, and adds 0 to the due total", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const seed = E_ALL.find((e) => e.branchId === B1 && e.source === "manual")!;
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${seed.studentId}, ${seed.courseId}, current_date) returning id`,
      );
      const page = await listTuitionLedger(tx, { branchIds: [B1], statuses: ["no_price"] });
      const totals = await tuitionLedgerTotals(tx, { branchIds: [B1], statuses: ["no_price"] });
      return { id: e.id, page, totals };
    });
    expect(r.page.items).toHaveLength(1);
    expect(r.page.items[0]).toMatchObject({ enrolmentId: r.id, status: "no_price", agreedPriceVnd: null, balanceVnd: null, paidVnd: 0, nextDueDate: null });
    expect(r.totals).toEqual({ rowCount: 1, pricedCount: 0, agreedPriceVnd: 0, paidVnd: 0, balanceVnd: 0, outstandingVnd: 0, creditVnd: 0 });
  });
});

describe("filters and totals (AC2)", () => {
  it("each filter keeps exactly the matching rows, and totals are the sums of the filtered rows", async () => {
    const course = E_ALL[0].courseId;
    const sales = userId("sales");
    const filters: [TuitionLedgerFilter, (e: (typeof E_ALL)[number], row: TuitionLedgerRow) => boolean][] = [
      [{ branchIds: [B2] }, (e) => e.branchId === B2],
      [{ ...BOTH, courseId: course }, (e) => e.courseId === course],
      [{ ...BOTH, salespersonId: sales }, (e) => e.salespersonUserId === sales],
      [{ ...BOTH, statuses: ["partly_paid"] }, (_, r) => r.status === "partly_paid"],
      [{ ...BOTH, statuses: ["unpaid", "paid"] }, (_, r) => r.status === "unpaid" || r.status === "paid"],
      [{ ...BOTH, enrolmentStatuses: ["active"] }, (_, r) => r.enrolmentStatus === "active"],
      [{ ...BOTH, enrolmentStatuses: ["cancelled"] }, (_, r) => r.enrolmentStatus === "cancelled"],
    ];
    await inRollback(ctx("branch_manager"), async (tx) => {
      const full = await all(tx, BOTH);
      for (const [f, keep] of filters) {
        const got = await all(tx, f);
        const want = full.filter((r) => keep(E_ALL.find((e) => e.id === r.enrolmentId)!, r));
        expect(ids(got)).toEqual(ids(want));
        const t = await tuitionLedgerTotals(tx, f);
        const sum = (k: (r: TuitionLedgerRow) => number) => want.reduce((s, r) => s + k(r), 0);
        expect(t).toEqual({
          rowCount: want.length,
          pricedCount: want.filter((r) => r.agreedPriceVnd !== null).length,
          agreedPriceVnd: sum((r) => r.agreedPriceVnd ?? 0),
          paidVnd: sum((r) => r.paidVnd),
          balanceVnd: sum((r) => r.balanceVnd ?? 0),
          outstandingVnd: sum((r) => Math.max(r.balanceVnd ?? 0, 0)),
          creditVnd: sum((r) => Math.max(-(r.balanceVnd ?? 0), 0)),
        });
      }
      expect(full.some((r) => r.status === "partly_paid")).toBe(true);
    });
  });

  it("due date range: the next due date is inside [from, to]; rows without one are left out", async () => {
    const [first, second] = PAY1.instalments.map((i) => i.dueDate);
    await inRollback(ctx("accountant"), async (tx) => {
      const exact = await all(tx, { ...BOTH, dueFrom: second, dueTo: second });
      expect(exact.map((r) => r.enrolmentId)).toContain(PAY1.enrolmentId);
      expect(exact.every((r) => r.nextDueDate === second)).toBe(true);
      const before = await all(tx, { ...BOTH, dueTo: first });
      expect(before.map((r) => r.enrolmentId)).not.toContain(PAY1.enrolmentId); // its next due is the second instalment
      const open = await all(tx, { ...BOTH, dueFrom: "2000-01-01" });
      const full = await all(tx, BOTH);
      expect(ids(open)).toEqual(ids(full.filter((r) => r.nextDueDate !== null)));
      expect(full.some((r) => r.nextDueDate === null)).toBe(true); // seeded enrolments without a schedule
    });
  });

  it("refuses unknown statuses, a null branch, an inverted range, a bad limit and a partial cursor (22023)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const ledger = (args: ReturnType<typeof sql>) => sql`select * from app_tuition_ledger(${args})`;
      const cases: [ReturnType<typeof sql>, string][] = [
        // 'overdue' is a filter value since 0073 (#257); 'late' is not.
        [sql`null, array['late']::text[], null, null, null, null, null, null, null, null, 10`, "tuition_ledger_filter"],
        [sql`null, null, array['paused']::text[], null, null, null, null, null, null, null, 10`, "tuition_ledger_filter"],
        [sql`array[null]::uuid[], null, null, null, null, null, null, null, null, null, 10`, "tuition_ledger_filter"],
        [sql`null, null, null, null, null, '2026-02-01'::date, '2026-01-01'::date, null, null, null, 10`, "tuition_ledger_filter"],
        [sql`null, null, null, null, null, null, null, null, null, null, 0`, "tuition_ledger_limit"],
        [sql`null, null, null, null, null, null, null, null, null, null, ${TUITION_LEDGER_EXPORT_MAX + 1}`, "tuition_ledger_limit"],
        [sql`null, null, null, null, null, null, null, 'a', null, null, 10`, "tuition_ledger_cursor"],
      ];
      for (const [args, constraint] of cases) expect(await fails(tx, ledger(args))).toEqual({ code: "22023", constraint });
      expect(await fails(tx, sql`select * from app_tuition_ledger_totals(null, array['x']::text[], null, null, null, null, null)`)).toEqual({
        code: "22023",
        constraint: "tuition_ledger_filter",
      });
      // The cap itself is accepted; an empty status list means no rows.
      expect(await rows(tx, ledger(sql`null, null, null, null, null, null, null, null, null, null, ${TUITION_LEDGER_EXPORT_MAX}`))).toHaveLength(E_ALL.length);
      expect(await rows(tx, ledger(sql`null, '{}'::text[], null, null, null, null, null, null, null, null, 10`))).toHaveLength(0);
    });
  });
});

describe("who sees what (AC5, AC6)", () => {
  it("'all branches' is only the caller's branches; asking for another branch returns nothing", async () => {
    const r = await inRollback(ctx("accountant", [B1]), async (tx) => ({
      // NULL branches at the database = every branch of the context
      dbAll: await rows<{ branch_id: string }>(tx, sql`select branch_id from app_tuition_ledger(null, null, null, null, null, null, null, null, null, null, 1000)`),
      other: await all(tx, { branchIds: [B2] }),
      both: await all(tx, BOTH),
      totals: await tuitionLedgerTotals(tx, { branchIds: [B2] }),
    }));
    expect(r.dbAll.length).toBe(E_ALL.filter((e) => e.branchId === B1).length);
    expect(r.dbAll.every((x) => x.branch_id === B1)).toBe(true);
    expect(r.other).toEqual([]);
    expect(ids(r.both)).toEqual(E_ALL.filter((e) => e.branchId === B1).map((e) => e.id).sort());
    expect(r.totals.rowCount).toBe(0);
  });

  it.each(["hr", "teacher"] as const)("%s reads zero rows and zero totals", async (role) => {
    const r = await inRollback(ctx(role), async (tx) => ({
      page: await listTuitionLedger(tx, BOTH),
      totals: await tuitionLedgerTotals(tx, BOTH),
      rows: await rows(tx, sql`select * from app_tuition_ledger_rows(null, null, null, null, null, null, null)`),
    }));
    expect(r.page.items).toEqual([]);
    expect(r.totals.rowCount).toBe(0);
    expect(r.totals.paidVnd).toBe(0);
    expect(r.rows).toEqual([]);
  });

  it("another tenant's owner reads none of this tenant's enrolments, even naming its branches", async () => {
    const r = await inRollback({ tenantId: B.id, userId: userId("owner", B), role: "owner", branchIds: B.branches.map((b) => b.id) }, async (tx) => ({
      theirs: await all(tx, BOTH),
      mine: await all(tx, { branchIds: B.branches.map((b) => b.id) }),
    }));
    expect(r.theirs).toEqual([]);
    expect(ids(r.mine)).toEqual(E_ALL_B.map((e) => e.id).sort());
  });
});

describe("export (AC4)", () => {
  it("returns all rows with totals, writes ledger.exported with the filter and row count only, readable by tuition roles only", async () => {
    const f: TuitionLedgerFilter = { branchIds: [B1], statuses: ["partly_paid", "unpaid"], dueFrom: "2000-01-01", dueTo: "2099-12-31" };
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const x = await exportTuitionLedger(tx, f);
      await recordLedgerExport(tx, f, { items: x.items, truncated: x.truncated });
      const [entry] = await rows<{ entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select entity_type, entity_id::text, branch_id, data from audit_log where action = 'ledger.exported'`,
      );
      await tx.execute(sql`select set_config('app.role', 'hr', true)`);
      const hr = await rows(tx, sql`select 1 from audit_log where action = 'ledger.exported'`);
      return { x, entry, hr, category: (await rows<{ c: string }>(tx, sql`select app_audit_action_category('ledger.exported') as c`))[0].c };
    });
    expect(r.x.truncated).toBe(false);
    expect(r.x.totals.rowCount).toBe(r.x.items.length);
    expect(r.x.items.length).toBeGreaterThan(0);
    expect(r.entry).toMatchObject({ entity_type: "branch", entity_id: B1, branch_id: B1 });
    expect(r.entry.data).toEqual({
      rows: r.x.items.length,
      truncated: false,
      branchCount: 1,
      tuitionStatuses: ["partly_paid", "unpaid"],
      dueFrom: "2000-01-01",
      dueTo: "2099-12-31",
    });
    expect(r.category).toBe("tuition");
    expect(r.hr).toEqual([]);
  });

  it("a several-branch export writes one entry per branch, rows counted per branch, never a no-branch entry", async () => {
    type Entry = { entity_type: string; entity_id: string; branch_id: string | null; data: { rows: number } & Record<string, unknown> };
    const all = sql`select entity_type, entity_id::text, branch_id::text, data from audit_log where action = 'ledger.exported' order by branch_id`;
    const r = await inRollback(ctx("owner"), async (tx) => {
      const x = await exportTuitionLedger(tx, { ...BOTH, enrolmentStatuses: null });
      await recordLedgerExport(tx, BOTH, { items: x.items, truncated: x.truncated });
      const owner = await rows<Entry>(tx, all);
      const read = async (role: StaffRole, branches: string[]) => {
        await tx.execute(sql`select set_config('app.role', ${role}, true), set_config('app.user_id', ${userId(role)}, true)`);
        await tx.execute(sql`select set_config('app.branch_ids', ${branches.join(",")}, true)`);
        return (await rows<Entry>(tx, all)).map((e) => e.branch_id);
      };
      return {
        x,
        owner,
        accountant: await read("accountant", [B1, B2]),
        sales2: await read("sales", [B2]),
        sales1: await read("sales", [B1]),
      };
    });
    const perBranch = (b: string) => r.x.items.filter((i) => i.branchId === b).length;
    expect(r.x.items.length).toBeGreaterThan(0);
    expect(r.owner).toEqual(
      [B1, B2].sort().map((b) => ({ entity_type: "branch", entity_id: b, branch_id: b, data: { rows: perBranch(b), truncated: false, branchCount: 2 } })),
    );
    expect(r.owner.some((e) => e.branch_id === null)).toBe(false);
    expect(r.owner.reduce((n, e) => n + e.data.rows, 0)).toBe(r.x.items.length);
    expect(r.accountant).toEqual([B1, B2].sort());
    // A sales user of branch 2 does not learn branch 1's counts (the leak a tenant entry had).
    expect(r.sales2).toEqual([B2]);
    expect(r.sales1).toEqual([B1]);
  });

  it("a branch with no exported row still gets an entry with rows 0", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await recordLedgerExport(tx, BOTH, { items: [{ branchId: B2 }], truncated: true });
      return rows<{ branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select branch_id::text, data from audit_log where action = 'ledger.exported' order by branch_id`,
      );
    });
    expect(Object.fromEntries(r.map((e) => [e.branch_id, e.data]))).toEqual({
      [B1]: { rows: 0, truncated: true, branchCount: 2 },
      [B2]: { rows: 1, truncated: true, branchCount: 2 },
    });
  });
});

describe("refactored readers (0032 and 0038 rules unchanged)", () => {
  it("app_tuition_status and app_payment_allocation keep their 1000-id cap and equal their internal readers", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const big = sql`array(select gen_random_uuid() from generate_series(1, 1001))`;
      expect((await fails(tx, sql`select * from app_tuition_status(${big})`)).code).toBe("54000");
      expect((await fails(tx, sql`select * from app_payment_allocation(${big})`)).code).toBe("54000");
      const a = await rows(tx, sql`select * from app_tuition_status(array(select id from enrolment))`);
      const b = await rows(tx, sql`select * from app_tuition_status_rows(array(select id from enrolment)) order by enrolment_id`);
      expect(a).toEqual(b);
      const c = await rows(tx, sql`select * from app_payment_allocation(array(select id from enrolment))`);
      const d = await rows(tx, sql`select * from app_payment_allocation_rows(array(select id from enrolment)) order by enrolment_id, sequence`);
      expect(c).toEqual(d);
      expect(c.length).toBeGreaterThan(0);
    });
  });

  it("give the same rows as the 0032 and 0038 formulations, with a void, a credit, a partial payment and no price", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${PAY1.enrolmentId} and voided_at is null`);
      await tx.execute(sql`select * from app_void_payment(${p.id}::uuid, 'Nhập sai')`);
      await tx.execute(record(PAY1.enrolmentId, 100_000));
      const pay2 = A.records.payments.find((x) => x.branchId === B2)!;
      await tx.execute(record(pay2.enrolmentId, E_ALL.find((e) => e.id === pay2.enrolmentId)!.agreedPriceVnd, true));
      const seed = E_ALL.find((e) => e.branchId === B1 && e.source === "manual")!;
      await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
                           values (${A.id}, ${B1}, ${seed.studentId}, ${seed.courseId}, current_date)`);
      // 0032 knew no transfers (0050): the enrolments of the seed's branch transfers (#273,
      // week4.moves: the one left behind with its price released, and the one each created) are
      // left out; every other enrolment is compared.
      const moved = `{${A.records.week4.moves.map((m) => m.fromEnrolmentId).join(",")}}`;
      const notMoved = sql`e.id <> all(${moved}::uuid[])
                           and e.id not in (select t.to_enrolment_id from transfer t where t.from_enrolment_id = any(${moved}::uuid[]))`;
      const status = await rows(tx, sql`select * from app_tuition_status(array(select e.id from enrolment e where ${notMoved}))`);
      const status0032 = await rows(
        tx,
        sql`select e.id as enrolment_id, e.branch_id, pr.agreed_price_vnd, pd.paid as paid_vnd, pr.agreed_price_vnd - pd.paid as balance_vnd,
                   case when pr.agreed_price_vnd is null then 'no_price' when pd.paid >= pr.agreed_price_vnd then 'paid'
                        when pd.paid > 0 then 'partly_paid' else 'unpaid' end as status
              from enrolment e
              left join lateral (select ep.agreed_price_vnd from enrolment_price ep where ep.enrolment_id = e.id order by ep.revision desc limit 1) pr on true
              cross join lateral (select coalesce(sum(p.amount_vnd), 0)::bigint as paid from payment p where p.enrolment_id = e.id and p.voided_at is null) pd
             where ${notMoved}
             order by e.id`,
      );
      expect(status).toEqual(status0032);
      const alloc = await rows(tx, sql`select * from app_payment_allocation(array(select id from enrolment))`);
      const alloc0038 = await rows(
        tx,
        sql`select a.enrolment_id, a.id as payment_schedule_id, a.sequence, a.due_date, a.amount_vnd, a.paid as paid_vnd,
                   case when a.paid >= a.amount_vnd then 'paid' when a.paid > 0 then 'partly_paid' else 'unpaid' end as status,
                   0::bigint as released_vnd -- 0050: nothing released without refunds or transfers
              from (select s.enrolment_id, s.id, s.sequence, s.due_date, s.amount_vnd,
                           app_payment_allocated(pd.paid::bigint, coalesce(sum(s.amount_vnd) over (partition by s.enrolment_id order by s.sequence, s.id
                             rows between unbounded preceding and 1 preceding), 0)::bigint, s.amount_vnd) as paid
                      from enrolment e join payment_schedule s on s.enrolment_id = e.id and s.status = 'due'
                      cross join lateral (select coalesce(sum(p.amount_vnd), 0) as paid from payment p where p.enrolment_id = e.id and p.voided_at is null) pd) a
             order by a.enrolment_id, a.sequence`,
      );
      expect(alloc).toEqual(alloc0038);
      expect(new Set(status.map((x) => (x as { status: string }).status))).toEqual(new Set(["paid", "partly_paid", "unpaid", "no_price"]));
    });
  });
});
