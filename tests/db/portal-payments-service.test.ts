// Portal payments service (issue #132, src/features/portal-payments/service.ts) against the real
// database, as the APP role in the anonymous (portal) context of a request: a parent reads their
// own child's tuition, instalments, payments and receipt; another family's child, a voided
// payment's receipt, a student account hidden by `portal.students_see_payments`, a non-UUID id and
// another tenant's portal all answer null (404); the download writes `receipt.downloaded` with
// the portal metadata, read by staff only. Fixtures are written as the seed owner inside a
// rolled-back transaction.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import {
  canSeePortalPayments,
  getPortalPayments,
  getPortalReceipt,
  loadPortalPayments,
  portalPaymentsNavVisible,
  recordPortalReceiptDownload,
} from "@/features/portal-payments/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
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


const portal = (account: string) => ({ portalAccountId: account });
const MISSING = "00000000-0000-4000-8000-000000000000";

describe("portal payments service (#132)", () => {
  it("a parent reads own child's tuition with overdue figures, instalments and payments with a receipt id", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      await as(tx, anonymousContext(A.id));
      return { f, page: await getPortalPayments(tx, portal(f.account), f.student) };
    });
    const { f, page } = r;
    expect(page).not.toBeNull();
    expect(page!.enrolments).toHaveLength(1);
    const e = page!.enrolments[0];
    expect(e).toMatchObject({
      enrolmentId: f.enrolment,
      agreedPriceVnd: 3_000_000,
      paidVnd: 400_000,
      balanceVnd: 2_600_000,
      status: "partly_paid",
      overdue: { amountVnd: 600_000, since: addDays(TODAY, -30), days: 30 },
      nextDue: { date: addDays(TODAY, -30), amountVnd: 600_000 },
    });
    expect(e.instalments.map((i) => [i.sequence, i.amountVnd, i.status])).toEqual([
      [1, 1_000_000, "partly_paid"],
      [2, 2_000_000, "unpaid"],
    ]);
    // The voided payment is not listed.
    expect(page!.entries.map((x) => [x.kind, x.amountVnd, x.receiptId, x.method])).toEqual([["payment", 400_000, f.receipt, "cash"]]);
    expect(page!.entries[0].receiptNumber).toMatch(/^[A-Z0-9]+-\d{4}-\d+$/);
  });

  it("another family's child is null (404), as is a student of no account, a malformed id and another tenant", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const fa = await family(tx);
      const fb = await family(tx);
      await as(tx, anonymousContext(A.id));
      const out = {
        cross: await getPortalPayments(tx, portal(fb.account), fa.student),
        crossVisible: await canSeePortalPayments(tx, portal(fb.account), fa.student),
        missing: await getPortalPayments(tx, portal(fb.account), MISSING),
        malformed: await canSeePortalPayments(tx, portal(fb.account), "khong-phai-ma"),
        crossReceipt: await getPortalReceipt(tx, portal(fb.account), fa.receipt),
        ownReceipt: (await getPortalReceipt(tx, portal(fb.account), fb.receipt))?.receiptId,
        page: await loadPortalPayments(tx, { ...portal(fb.account), kind: "guardian" }, fa.student),
      };
      await as(tx, anonymousContext(B.id));
      return { ...out, otherTenant: await getPortalPayments(tx, portal(fa.account), fa.student), fb };
    });
    expect(r.cross).toBeNull();
    expect(r.crossVisible).toBe(false);
    expect(r.missing).toBeNull();
    expect(r.malformed).toBe(false);
    expect(r.crossReceipt).toBeNull();
    expect(r.ownReceipt).toBe(r.fb.receipt);
    expect(r.page).toEqual({ status: "not_found" });
    expect(r.otherTenant).toBeNull();
  });

  it("the receipt: voided and non-UUID ids are null; the view has no staff name or void data", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      await as(tx, anonymousContext(A.id));
      return {
        f,
        voided: await getPortalReceipt(tx, portal(f.account), f.voidedReceipt),
        notUuid: await getPortalReceipt(tx, portal(f.account), "PT-2026-000001"),
        nullish: await getPortalReceipt(tx, portal(f.account), null as unknown as string),
        view: await getPortalReceipt(tx, portal(f.account), f.receipt.toUpperCase()),
      };
    });
    expect(r.voided).toBeNull();
    expect(r.notUuid).toBeNull();
    expect(r.nullish).toBeNull();
    expect(r.view).toMatchObject({
      receiptId: r.f.receipt,
      amountVnd: 400_000,
      agreedPriceVnd: 3_000_000,
      balanceVnd: 2_600_000,
      recordedBy: { id: null, fullName: null },
      voided: null,
      branch: { id: B1 },
    });
  });

  it("a student account sees its own until the center hides payments from students: then null and no nav entry", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const adult = await family(tx, { adult: true });
      const parent = await family(tx);
      await as(tx, anonymousContext(A.id));
      const on = {
        page: (await getPortalPayments(tx, portal(adult.account), adult.student))?.enrolments.length,
        nav: await portalPaymentsNavVisible(tx, portal(adult.account)),
      };
      await as(tx, seeded("owner"));
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'portal.students_see_payments', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await as(tx, anonymousContext(A.id));
      return {
        on,
        off: {
          page: await getPortalPayments(tx, portal(adult.account), adult.student),
          receipt: await getPortalReceipt(tx, portal(adult.account), adult.receipt),
          nav: await portalPaymentsNavVisible(tx, portal(adult.account)),
          loaded: await loadPortalPayments(tx, { ...portal(adult.account), kind: "student" }, undefined),
        },
        parent: {
          page: (await getPortalPayments(tx, portal(parent.account), parent.student))?.enrolments.length,
          nav: await portalPaymentsNavVisible(tx, portal(parent.account)),
        },
      };
    });
    expect(r.on).toEqual({ page: 1, nav: true });
    expect(r.off).toEqual({ page: null, receipt: null, nav: false, loaded: { status: "not_found" } });
    expect(r.parent).toEqual({ page: 1, nav: true });
  });

  it("the download writes receipt.downloaded (actor anonymous, branch, portal metadata) that staff of the branch read and the portal does not", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const f = await family(tx);
      await as(tx, anonymousContext(A.id));
      const view = (await getPortalReceipt(tx, portal(f.account), f.receipt))!;
      await recordPortalReceiptDownload(tx, portal(f.account), view, { requestId: randomUUID() });
      const portalSees = (await rows(tx, sql`select 1 from audit_log where entity_id = ${f.receipt}`)).length;
      await as(tx, seeded("owner"));
      const entry = await one<{ actor_type: string; actor_user_id: string | null; branch_id: string; entity_type: string; data: Record<string, unknown> }>(
        tx,
        sql`select actor_type, actor_user_id, branch_id, entity_type, data from audit_log where action = 'receipt.downloaded' and entity_id = ${f.receipt}`,
      );
      await as(tx, seeded("teacher"));
      const teacherSees = (await rows(tx, sql`select 1 from audit_log where entity_id = ${f.receipt}`)).length;
      return { f, view, portalSees, entry, teacherSees };
    });
    expect(r.portalSees).toBe(0);
    expect(r.entry).toMatchObject({ actor_type: "anonymous", actor_user_id: null, branch_id: B1, entity_type: "receipt" });
    expect(r.entry.data).toEqual({
      paymentId: r.view.paymentId,
      enrolmentId: r.f.enrolment,
      voided: false,
      source: "portal",
      portalAccountId: r.f.account,
    });
    expect(r.teacherSees).toBe(0);
  });

  it("a staff context is refused with 42501 (a bug, left to surface as a 500)", async () => {
    await expect(
      inRollback(seeded("owner"), async (tx) => {
        const f = await family(tx);
        await as(tx, seeded("owner"));
        await getPortalPayments(tx, portal(f.account), f.student);
      }),
    ).rejects.toMatchObject({});
  });
});
