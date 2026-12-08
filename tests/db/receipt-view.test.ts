// Receipt view (issue #85, migration 0039), against the seeded database as the APP role (iem_app).
// Tests run in rolled-back transactions.
// * AC2: app_receipt_detail()/getReceipt return the center, branch, number, student, course,
//   amount, method, recorder and the balance as at issue (derived, not rewritten later).
// * AC4: a voided payment's receipt keeps its number and carries the void.
// * AC5: teacher and HR read nothing; another branch or tenant reads nothing.
// * AC6: recordReceiptDownload writes receipt.downloaded, ids only, restricted as tuition.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { recordPayment, voidPayment } from "@/modules/records/payments";
import { getReceipt, recordReceiptDownload } from "@/modules/records/receipts";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const E1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const PRICE1 = E1.agreedPriceVnd;
const FIRST1 = PAY1.instalments[0].amountVnd;
const BRANCH1 = A.branches.find((b) => b.id === B1)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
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
/** The seeded receipt of a seed payment, read as the owner. */
async function seededReceiptId(tx: Tx, enrolmentId: string): Promise<string> {
  const [r] = await rows<{ id: string }>(
    tx,
    sql`select r.id from receipt r join payment p on p.tenant_id = r.tenant_id and p.id = r.payment_id
         where p.enrolment_id = ${enrolmentId} and p.idempotency_key in (${PAY1.idempotencyKey}, ${PAY2.idempotencyKey})`,
  );
  return r.id;
}
let R1: string;
let R2: string;
beforeAll(async () => {
  [R1, R2] = await inRollback(ctx("owner"), async (tx) => [
    await seededReceiptId(tx, PAY1.enrolmentId),
    await seededReceiptId(tx, PAY2.enrolmentId),
  ]);
});

describe("getReceipt (AC2)", () => {
  it("returns everything the receipt shows, with the balance after the payment", async () => {
    const r = await inRollback(ctx("accountant"), (tx) => getReceipt(tx, R1));
    expect(r).not.toBeNull();
    expect(r!.receiptNumber).toMatch(new RegExp(`^${BRANCH1.code}-\\d{4}-\\d{5}$`));
    expect(r!.center).toMatchObject({ name: A.name, primaryColor: A.primaryColor, timeZone: "Asia/Ho_Chi_Minh" });
    expect(r!.branch).toMatchObject({ id: B1, code: BRANCH1.code, name: BRANCH1.name });
    expect(r!.amountVnd).toBe(FIRST1);
    expect(r!.method).toBe(PAY1.method);
    expect(r!.recordedBy).toEqual({ id: user("owner").id, fullName: user("owner").fullName });
    expect(r!.enrolmentId).toBe(PAY1.enrolmentId);
    expect(r!.student.id).toBe(E1.studentId);
    expect(r!.student.fullName.length).toBeGreaterThan(0);
    expect(r!.course.name.length).toBeGreaterThan(0);
    expect(r!.agreedPriceVnd).toBe(PRICE1);
    expect(r!.paidTotalVnd).toBe(FIRST1);
    expect(r!.balanceVnd).toBe(PRICE1 - FIRST1);
    expect(r!.voided).toBeNull();
    expect(r!.issuedAt).toBeInstanceOf(Date);
    expect(r!.paidAt.getTime()).toBeLessThan(Date.now());
  });

  it("keeps the balance as at issue: later payments and price changes do not rewrite a receipt", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const later = await recordPayment(tx, {
        enrolmentId: PAY1.enrolmentId,
        amountVnd: 1000,
        method: "cash",
        paidAt: new Date(Date.now() - 3 * 24 * 3600_000), // dated before the seed payment
        idempotencyKey: crypto.randomUUID(),
      });
      await tx.execute(
        sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, agreed_price_vnd)
            select tenant_id, branch_id, enrolment_id, max(revision) + 1, ${PRICE1 + 500_000}
              from enrolment_price where enrolment_id = ${PAY1.enrolmentId} group by tenant_id, branch_id, enrolment_id`,
      );
      return { seeded: await getReceipt(tx, R1), later: await getReceipt(tx, later.receiptId), returned: later.balanceVnd };
    });
    expect(r.seeded!.balanceVnd).toBe(PRICE1 - FIRST1);
    expect(r.seeded!.paidTotalVnd).toBe(FIRST1);
    // The new receipt shows what app_record_payment returned (the price row of the same
    // transaction counts: it existed when the transaction ended).
    expect(r.later!.paidTotalVnd).toBe(FIRST1 + 1000);
    expect(r.later!.agreedPriceVnd).toBe(PRICE1 + 500_000);
    expect(r.later!.balanceVnd).toBe(PRICE1 + 500_000 - FIRST1 - 1000);
    expect(r.returned).toBe(PRICE1 - FIRST1 - 1000);
  });

  it("returns null for an id that is not a UUID or does not exist", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => [await getReceipt(tx, "nope"), await getReceipt(tx, crypto.randomUUID())]);
    expect(r).toEqual([null, null]);
  });
});

describe("voided payment (AC4)", () => {
  it("keeps the number and balance, and carries the void", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const before = await getReceipt(tx, R1);
      await voidPayment(tx, { paymentId: before!.paymentId, reason: "Nhập nhầm số tiền" });
      const after = await getReceipt(tx, R1);
      // A payment recorded after the void: the voided payment no longer counts in its balance.
      const next = await recordPayment(tx, {
        enrolmentId: PAY1.enrolmentId,
        amountVnd: 2000,
        method: "cash",
        paidAt: new Date(Date.now() - 60_000),
        idempotencyKey: crypto.randomUUID(),
      });
      return { before: before!, after: after!, next: (await getReceipt(tx, next.receiptId))! };
    });
    expect(r.after.receiptNumber).toBe(r.before.receiptNumber);
    expect(r.after.balanceVnd).toBe(r.before.balanceVnd);
    expect(r.after.voided).toEqual({ at: expect.any(Date), reason: "Nhập nhầm số tiền", byName: user("accountant").fullName });
    expect(r.next.paidTotalVnd).toBe(2000);
    expect(r.next.balanceVnd).toBe(PRICE1 - 2000);
    expect(r.next.voided).toBeNull();
  });
});

describe("who reads a receipt (AC5)", () => {
  const read = (c: RequestContext, id: () => string) =>
    inRollback(c, async (tx) => ({
      view: await getReceipt(tx, id()),
      rows: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from app_receipt_detail(${id()}::uuid)`))[0].n,
    }));

  it.each(["owner", "accountant", "branch_manager"] as const)("%s of the branch reads it", async (role) => {
    expect((await read(ctx(role), () => R1)).view?.receiptId).toBe(R1);
  });
  it("sales reads its own branch's receipt only", async () => {
    expect((await read(ctx("sales"), () => R2)).view?.receiptId).toBe(R2);
    expect(await read(ctx("sales"), () => R1)).toEqual({ view: null, rows: 0 });
  });
  it("a branch manager of another branch reads nothing", async () => {
    expect(await read(ctx("branch_manager"), () => R2)).toEqual({ view: null, rows: 0 });
  });
  it.each(["teacher", "hr"] as const)("%s reads nothing, at any branch", async (role) => {
    expect(await read(ctx(role, [B1, B2]), () => R1)).toEqual({ view: null, rows: 0 });
    expect(await read(ctx(role, [B1, B2]), () => R2)).toEqual({ view: null, rows: 0 });
  });
  it("another tenant's owner reads nothing", async () => {
    const other: RequestContext = {
      tenantId: B.id,
      userId: B.users.find((u) => u.role === "owner")!.id,
      role: "owner",
      branchIds: B.branches.map((b) => b.id),
    };
    expect(await read(other, () => R1)).toEqual({ view: null, rows: 0 });
  });
  it("a system context reads nothing", async () => {
    const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
    expect(await read(system, () => R1)).toEqual({ view: null, rows: 0 });
  });
});

describe("receipt.downloaded (AC6)", () => {
  type Entry = { action: string; entity_type: string; entity_id: string; branch_id: string; metadata: Record<string, unknown> };
  const entry = (tx: Tx) =>
    rows<Entry>(
      tx,
      sql`select action, entity_type, entity_id, branch_id, data as metadata from audit_log
           where action = 'receipt.downloaded' and entity_id = ${R1}`,
    );

  it("writes ids and the voided flag only, readable by tuition roles only", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const view = (await getReceipt(tx, R1))!;
      await recordReceiptDownload(tx, view);
      const own = await entry(tx);
      // Same transaction, other contexts: the restricted policy hides it from HR and teachers.
      const asRole = async (role: StaffRole) => {
        await setRequestContext(tx, ctx(role, [B1, B2]));
        return (await entry(tx)).length;
      };
      return { own, view, hr: await asRole("hr"), teacher: await asRole("teacher") };
    });
    expect(r.own).toEqual([
      {
        action: "receipt.downloaded",
        entity_type: "receipt",
        entity_id: R1,
        branch_id: B1,
        metadata: { paymentId: r.view.paymentId, enrolmentId: PAY1.enrolmentId, voided: false },
      },
    ]);
    expect(r.hr).toBe(0);
    expect(r.teacher).toBe(0);
  });
});
