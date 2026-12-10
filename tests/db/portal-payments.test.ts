// Portal payments page (issue #132, migration 0119, defaults rows 31 and 121, ADR 0012): the
// portal tuition readers with the overdue figures and receipt ids, app_portal_receipt_detail
// (the receipt PDF row for the portal) and app_portal_tuition_visible (the rule, for the app). Proven here,
// as iem_app in the anonymous (portal) context:
// * a parent reads their own child's figures and receipts; the figures equal the staff view of
//   the same enrolment (app_tuition_status, app_tuition_overdue, app_receipt_detail);
// * another family's account, another tenant's portal and a staff context read nothing (staff:
//   42501); a voided payment's receipt is not returned;
// * a student account reads its own until portal.students_see_payments is off, then nothing;
// * the portal receipt carries no staff name or void reason;
// * a `receipt.downloaded` entry written in the portal context is stored and read only by staff.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0119, REAPPLY_0119, ROLLBACK_0119, UP_0119 } from "./rollback-0119";
import { REAPPLY_0120, ROLLBACK_0120 } from "./rollback-0120";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const STARTERS = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const userId = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const seeded = (role: StaffRole): RequestContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};
const NOW = new Date(Date.now() - 3600_000).toISOString();
const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(d);
const TODAY = localDay(new Date());
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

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
type Q = ReturnType<typeof sql>;
async function rows<T = Record<string, unknown>>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T = Record<string, unknown>>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
async function failCode(tx: Tx, q: Q): Promise<string | undefined> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return (err.cause ?? err).code;
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
async function setSetting(tx: Tx, key: string, value: unknown): Promise<void> {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}

let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0109${String(++phoneSeq).padStart(6, "0")}`;

type Family = { student: string; enrolment: string; account: string; receipt: string; voidedReceipt: string };

/**
 * As the owner: a student with one enrolment (agreed 3 000 000), instalments of 1 000 000 due 30
 * days ago and 2 000 000 due in 30 days, a payment of 400 000 (overdue 600 000) and a second
 * payment of 100 000 that is voided; a guardian account, or a student account for an adult.
 */
async function family(tx: Tx, opts: { adult?: boolean } = {}): Promise<Family> {
  const phone = newPhone();
  const s = await one<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
        values (${A.id}, ${B1}, ${`PP-${randomUUID().slice(0, 8)}`}, 'enrolled', 'Học Viên Học Phí Cổng (Mẫu)',
                ${opts.adult ? "2000-01-01" : "2016-01-01"}::date, ${opts.adult ? phone : null}, ${opts.adult ? true : false}) returning id`,
  );
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
        values (${A.id}, ${B1}, ${s.id}, ${STARTERS.id}, ${addDays(TODAY, -40)}::date) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${B1}, ${e.id}, 1, ${STARTERS.feeVnd}, 3000000, ${userId("owner")})`);
  const stamp = (await one<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${e.id}::uuid) as s`)).s;
  const items = [
    { dueDate: addDays(TODAY, -30), amountVnd: 1_000_000 },
    { dueDate: addDays(TODAY, 30), amountVnd: 2_000_000 },
  ];
  await tx.execute(sql`select * from app_replace_payment_schedule(${e.id}::uuid, ${stamp}, ${JSON.stringify(items)}::jsonb)`);
  const paid = await one<{ receipt_id: string }>(
    tx,
    sql`select * from app_record_payment(${e.id}::uuid, 400000::bigint, 'cash', ${NOW}::timestamptz, null::text, false, ${randomUUID()}::uuid)`,
  );
  const voided = await one<{ payment_id: string; receipt_id: string }>(
    tx,
    sql`select * from app_record_payment(${e.id}::uuid, 100000::bigint, 'bank_transfer', ${NOW}::timestamptz, null::text, false, ${randomUUID()}::uuid)`,
  );
  await tx.execute(sql`select * from app_void_payment(${voided.payment_id}::uuid, 'Ghi nhầm số tiền (mẫu)')`);
  let account: { id: string };
  if (opts.adult) {
    account = await one(tx, sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${s.id}, ${phone}) returning id`);
  } else {
    const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Học Phí Cổng (Mẫu)', ${phone}) returning id`);
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s.id}, ${g.id}, 'mother')`);
    account = await one(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${phone}) returning id`);
  }
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${account.id}, ${s.id})`);
  return { student: s.id, enrolment: e.id, account: account.id, receipt: paid.receipt_id, voidedReceipt: voided.receipt_id };
}

type Tuition = {
  enrolment_id: string;
  agreed_price_vnd: string;
  paid_vnd: string;
  balance_vnd: string;
  status: string;
  next_due_date: string;
  next_due_vnd: string;
  overdue_vnd: string;
  overdue_since: string | null;
  days_overdue: number | null;
};
type Payment = { entry_id: string; kind: string; amount_vnd: string; receipt_number: string | null; receipt_id: string | null };

const portalRead = async (tx: Tx, account: string, student: string, receipt: string) => ({
  allowed: (await one<{ a: boolean }>(tx, sql`select app_portal_tuition_visible(${account}::uuid, ${student}::uuid) as a`)).a,
  tuition: await rows<Tuition>(
    tx,
    sql`select enrolment_id, agreed_price_vnd, paid_vnd, balance_vnd, status, next_due_date::text, next_due_vnd,
               overdue_vnd, overdue_since::text, days_overdue
          from app_portal_student_tuition(${account}::uuid, ${student}::uuid)`,
  ),
  instalments: await rows(tx, sql`select * from app_portal_student_instalments(${account}::uuid, ${student}::uuid)`),
  payments: await rows<Payment>(tx, sql`select * from app_portal_student_payments(${account}::uuid, ${student}::uuid)`),
  receipt: await rows(tx, sql`select * from app_portal_receipt_detail(${account}::uuid, ${receipt}::uuid)`),
});
const NOTHING = { allowed: false, tuition: [], instalments: [], payments: [], receipt: [] };

describe("portal payments (#132, migration 0119)", () => {
  it("a parent reads their own child's figures and receipt, equal to the staff view; no staff names", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      const staff = {
        status: await one(tx, sql`select agreed_price_vnd, paid_vnd, balance_vnd, status from app_tuition_status(array[${f.enrolment}]::uuid[])`),
        overdue: await one(tx, sql`select overdue_vnd, overdue_since::text, days_overdue from app_tuition_overdue(array[${f.enrolment}]::uuid[], null::date)`),
        receipt: await one(tx, sql`select * from app_receipt_detail(${f.receipt}::uuid)`),
      };
      await as(tx, anonymousContext(A.id));
      return { f, staff, portal: await portalRead(tx, f.account, f.student, f.receipt) };
    });
    const { f, staff, portal } = r;
    expect(portal.allowed).toBe(true);
    expect(portal.tuition).toHaveLength(1);
    const t = portal.tuition[0];
    expect(t).toMatchObject({
      enrolment_id: f.enrolment,
      agreed_price_vnd: "3000000",
      paid_vnd: "400000",
      balance_vnd: "2600000",
      status: "partly_paid",
      next_due_date: addDays(TODAY, -30),
      next_due_vnd: "600000",
      overdue_vnd: "600000",
      overdue_since: addDays(TODAY, -30),
      days_overdue: 30,
    });
    // Same figures as the staff readers of the same enrolment.
    expect({ agreed_price_vnd: t.agreed_price_vnd, paid_vnd: t.paid_vnd, balance_vnd: t.balance_vnd, status: t.status }).toEqual(staff.status);
    expect({ overdue_vnd: t.overdue_vnd, overdue_since: t.overdue_since, days_overdue: t.days_overdue }).toEqual(staff.overdue);
    expect(portal.instalments).toHaveLength(2);
    // The voided payment is not listed; the payment carries its receipt id.
    expect(portal.payments.map((p) => [p.kind, p.amount_vnd, p.receipt_id])).toEqual([["payment", "400000", f.receipt]]);
    // The receipt row equals the staff row except the staff names and the void fields.
    expect(portal.receipt).toHaveLength(1);
    const hidden = ["recorded_by", "recorded_by_name", "voided_at", "void_reason", "voided_by_name"];
    const strip = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([k]) => !hidden.includes(k)));
    expect(strip(portal.receipt[0])).toEqual(strip(staff.receipt));
    expect(staff.receipt.recorded_by_name).not.toBeNull();
    for (const k of hidden) expect(portal.receipt[0][k], k).toBeNull();
    expect(portal.receipt[0]).toMatchObject({ amount_vnd: "400000", agreed_price_vnd: "3000000", paid_total_vnd: "400000", balance_vnd: "2600000" });
  });

  it("a voided payment's receipt is not returned to the portal", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      await as(tx, anonymousContext(A.id));
      return (await rows(tx, sql`select * from app_portal_receipt_detail(${f.account}::uuid, ${f.voidedReceipt}::uuid)`)).length;
    });
    expect(r).toBe(0);
  });

  it("another family's account reads nothing of the child, nor its receipt", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const fa = await family(tx);
      const fb = await family(tx);
      await as(tx, anonymousContext(A.id));
      return {
        cross: await portalRead(tx, fb.account, fa.student, fa.receipt),
        // Own child given, other family's receipt asked for: still nothing.
        receiptOnly: (await rows(tx, sql`select * from app_portal_receipt_detail(${fb.account}::uuid, ${fa.receipt}::uuid)`)).length,
        own: (await portalRead(tx, fb.account, fb.student, fb.receipt)).receipt.length,
      };
    });
    expect(r.cross).toEqual(NOTHING);
    expect(r.receiptOnly).toBe(0);
    expect(r.own).toBe(1);
  });

  it("another tenant's portal reads nothing; the app role reads no tuition table directly", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      await as(tx, anonymousContext(B.id));
      const other = await portalRead(tx, f.account, f.student, f.receipt);
      await as(tx, anonymousContext(A.id));
      const direct = await one(
        tx,
        sql`select (select count(*)::int from payment) as payment, (select count(*)::int from receipt) as receipt,
                   (select count(*)::int from payment_schedule) as schedule, (select count(*)::int from enrolment_price) as price`,
      );
      return { other, direct };
    });
    expect(r.other).toEqual(NOTHING);
    expect(r.direct).toEqual({ payment: 0, receipt: 0, schedule: 0, price: 0 });
  });

  it("a student account reads its own until the center hides payments from students; parents still read", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const parent = await family(tx);
      const adult = await family(tx, { adult: true });
      await as(tx, anonymousContext(A.id));
      const on = await portalRead(tx, adult.account, adult.student, adult.receipt);
      await as(tx, seeded("owner"));
      await setSetting(tx, "portal.students_see_payments", false);
      await as(tx, anonymousContext(A.id));
      return {
        on: [on.allowed, on.tuition.length, on.payments.length, on.receipt.length],
        off: await portalRead(tx, adult.account, adult.student, adult.receipt),
        parent: (await portalRead(tx, parent.account, parent.student, parent.receipt)).receipt.length,
      };
    });
    expect(r.on).toEqual([true, 1, 1, 1]);
    expect(r.off).toEqual(NOTHING);
    expect(r.parent).toBe(1);
  });

  it("staff contexts are refused (42501), whatever their role", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      const out: Record<string, (string | undefined)[]> = {};
      for (const role of ["owner", "accountant"] as const) {
        await as(tx, seeded(role));
        out[role] = [
          await failCode(tx, sql`select app_portal_tuition_visible(${f.account}::uuid, ${f.student}::uuid)`),
          await failCode(tx, sql`select * from app_portal_student_tuition(${f.account}::uuid, ${f.student}::uuid)`),
          await failCode(tx, sql`select * from app_portal_student_payments(${f.account}::uuid, ${f.student}::uuid)`),
          await failCode(tx, sql`select * from app_portal_receipt_detail(${f.account}::uuid, ${f.receipt}::uuid)`),
        ];
      }
      return out;
    });
    expect(r).toEqual({ owner: ["42501", "42501", "42501", "42501"], accountant: ["42501", "42501", "42501", "42501"] });
  });

  it("a portal receipt download entry (receipt.downloaded, anonymous) is stored with its branch and read by staff only", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      await as(tx, anonymousContext(A.id));
      const marker = randomUUID();
      await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id, data, request_id)
                           values (app_current_tenant_id(), (select id from branch where id = ${B1}), 'anonymous', 'receipt.downloaded',
                                   'receipt', ${f.receipt},
                                   ${JSON.stringify({ paymentId: randomUUID(), enrolmentId: f.enrolment, voided: false, source: "portal", portalAccountId: f.account })}::jsonb,
                                   ${marker})`);
      const portalSees = (await rows(tx, sql`select 1 from audit_log where request_id = ${marker}`)).length;
      await as(tx, seeded("owner"));
      const owner = await one<{ branch_id: string; actor_type: string }>(tx, sql`select branch_id, actor_type from audit_log where request_id = ${marker}`);
      await as(tx, seeded("teacher"));
      const teacherSees = (await rows(tx, sql`select 1 from audit_log where request_id = ${marker}`)).length;
      return { portalSees, owner, teacherSees };
    });
    expect(r.portalSees).toBe(0);
    expect(r.owner).toEqual({ branch_id: B1, actor_type: "anonymous" });
    expect(r.teacherSees).toBe(0);
  });
});

describe("rollback of 0119 (owner role, rolled back)", () => {
  it("ROLLBACK_0119 restores 0050's readers and drops the new functions; REAPPLY_0119 puts them back", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ fns: number; tuition: string; payments: string }[]>`
          select (select count(*)::int from pg_proc where proname in ('app_portal_receipt_detail', 'app_portal_tuition_visible')) as fns,
                 (select pg_get_function_result(oid) like '%days_overdue%' from pg_proc where proname = 'app_portal_student_tuition') as tuition,
                 (select pg_get_function_result(oid) like '%receipt_id%' from pg_proc where proname = 'app_portal_student_payments') as payments`
      )[0];
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        await tx.unsafe(ROLLBACK_0119);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0119);
        out = { before, down, up: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { fns: 2, tuition: true, payments: true };
    expect(out).toEqual({ before: on, down: { fns: 0, tuition: false, payments: false }, up: on });
    // 0120 (#144) is newer: ROLLBACK_0119 rolls it back first and REAPPLY_0119 re-applies it last.
    expect(ROLLBACK_0119).toBe(`${ROLLBACK_0120}\n${DOWN_0119}`);
    expect(REAPPLY_0119).toBe(`${UP_0119}\n${REAPPLY_0120}`);
  });
});
