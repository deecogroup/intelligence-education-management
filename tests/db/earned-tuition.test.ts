// Earned tuition inputs (issue #124, migration 0052), against the seeded database as the APP role
// (iem_app). Every test runs in a rolled-back transaction; nothing is committed.
// * Who: owner, branch managers and accountants of the branch; sales, HR, teachers, the portal and
//   the system actor are refused (42501 earned_tuition_role); another branch or tenant returns
//   nothing. app_can_read_finance() agrees with can(ctx, "read", "finance_reports").
// * What: sessions used (present, late, unexcused absent; not excused, not cancelled sessions,
//   by the session's local date), the planned period of a month course, active pauses, the end
//   event (transfer date, effective date of an ending refund), and paid / released as of the
//   day before the period and its last day.
// * Rollback of 0052: down and up again inside one transaction.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withSystemActor, withTenant } from "@/db/tenant";
import { can, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0060 } from "./rollback-0060";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const seeded = (role: StaffRole, t = A): RequestContext & PermissionContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const STARTERS = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.length === 2)!;
const OTHER_B1 = rec.courses.find((c) => c.billingUnit === "sessions" && c.id !== STARTERS.id && c.branchIds.includes(B1))!;
const MONTHS = rec.courses.find((c) => c.billingUnit === "months")!;
const TEACHER_B1 = rec.schedule.teachers.find((t) => t.branchIds.includes(B1))!;
const ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];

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
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: Q): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string };
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
async function as(tx: Tx, c: Parameters<typeof setRequestContext>[1]): Promise<void> {
  await setRequestContext(tx, c);
}
const setSetting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

type Input = {
  enrolment_id: string;
  branch_id: string;
  enrolment_status: string;
  billing_unit: string;
  start_date: string;
  agreed_price_vnd: string | null;
  sessions_purchased: number | null;
  period_days: number | null;
  pauses: { startsOn: string; endsOn: string }[];
  end_on: string | null;
  end_reason: string | null;
  attended_open: number;
  attended_close: number;
  expired_credits_open: number;
  expired_credits_close: number;
  paid_open_vnd: string;
  paid_close_vnd: string;
  released_open_vnd: string;
  released_close_vnd: string;
};
const inputs = (branchIds: string[] | null, from: string, to: string) =>
  sql`select * from app_earned_tuition_inputs(${branchIds === null ? null : `{${branchIds.join(",")}}`}::uuid[], ${from}::date, ${to}::date)`;
const inputOf = async (tx: Tx, enrolmentId: string, from: string, to: string, branchIds: string[] | null = null) =>
  (await rows<Input>(tx, inputs(branchIds, from, to))).find((r) => r.enrolment_id === enrolmentId);

let seq = 0;
const tag = () => `ET-${++seq}-${Date.now().toString(36)}`;

/** A new student with one enrolment and its agreed price, written as the owner. */
async function enrol(
  tx: Tx,
  o: { branchId: string; courseId: string; start: string; price: number | null; sessionsPurchased?: number | null },
): Promise<{ enrolmentId: string; studentId: string }> {
  await as(tx, seeded("owner"));
  const code = tag();
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${o.branchId}, ${code}, ${`Học Viên Doanh Thu ${code} (Mẫu)`}) returning id`,
  );
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
        values (${A.id}, ${o.branchId}, ${s.id}, ${o.courseId}, ${o.start}::date, ${o.sessionsPurchased ?? null}) returning id`,
  );
  if (o.price !== null) {
    // The owner may agree any price; the list price must be the course's current fee (or none).
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                         values (${A.id}, ${o.branchId}, ${e.id},
                                 (select f.fee_vnd from course_fee f where f.course_id = ${o.courseId} and f.branch_id = ${o.branchId}),
                                 ${o.price}, ${seeded("owner").userId})`);
  }
  return { enrolmentId: e.id, studentId: s.id };
}

const pay = (enrolmentId: string, amount: number, day: string) =>
  sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${`${day}T00:00:00+07:00`}::timestamptz,
        'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`;

/**
 * The session scenario at branch 1: 10 sessions purchased for 10 000 000 đ. Sessions (local time,
 * Asia/Ho_Chi_Minh) and marks:
 *   Jan 05 present, Jan 12 late, Jan 19 absent, Jan 26 excused,
 *   Feb 01 06:00 present (Jan 31 23:00 UTC: a February session), Feb 09 present,
 *   Feb 16 present on a session cancelled afterwards (not counted).
 * Payments: 4 000 000 on Jan 03, 3 000 000 on Feb 10.
 */
async function sessionScenario(tx: Tx) {
  const { enrolmentId, studentId } = await enrol(tx, {
    branchId: B1,
    courseId: STARTERS.id,
    start: "2026-01-05",
    price: 10_000_000,
    sessionsPurchased: 10,
  });
  const code = tag();
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
        values (${A.id}, ${B1}, ${STARTERS.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${TEACHER_B1.id}, '2026-01-05', 10) returning id`,
  );
  const [ce] = await rows<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B1}, ${c.id}, ${enrolmentId}, ${studentId}, '2026-01-05') returning id`,
  );
  const marks: [string, string][] = [
    ["2026-01-05T18:00:00+07:00", "present"],
    ["2026-01-12T18:00:00+07:00", "late"],
    ["2026-01-19T18:00:00+07:00", "absent"],
    ["2026-01-26T18:00:00+07:00", "excused"],
    ["2026-02-01T06:00:00+07:00", "present"],
    ["2026-02-09T18:00:00+07:00", "present"],
    ["2026-02-16T18:00:00+07:00", "present"],
  ];
  const sessionIds: string[] = [];
  for (const [i, [at, status]] of marks.entries()) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
          values (${A.id}, ${B1}, ${c.id}, ${i + 1}, ${at}::timestamptz, ${at}::timestamptz + interval '90 minutes', ${TEACHER_B1.id}) returning id`,
    );
    await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                         values (${A.id}, ${B1}, ${s.id}, ${c.id}, ${ce.id}, ${studentId}, ${status})`);
    sessionIds.push(s.id);
  }
  await tx.execute(sql`update class_session set status = 'cancelled' where id = ${sessionIds[6]}`);
  await tx.execute(pay(enrolmentId, 4_000_000, "2026-01-03"));
  await tx.execute(pay(enrolmentId, 3_000_000, "2026-02-10"));
  return { enrolmentId, studentId, classId: c.id };
}

/**
 * The month scenario at branch 2: three months from Jan 01 for 9 000 000 đ (90 days), paid in full
 * on Jan 01; an active pause Jan 11-20 and a cancelled one Mar 01-05.
 */
async function monthScenario(tx: Tx) {
  const { enrolmentId, studentId } = await enrol(tx, { branchId: B2, courseId: MONTHS.id, start: "2026-01-01", price: 9_000_000 });
  await tx.execute(pay(enrolmentId, 9_000_000, "2026-01-01"));
  const pause = (from: string, to: string) =>
    rows<{ id: string }>(
      tx,
      sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
          values (${A.id}, ${B2}, ${enrolmentId}, ${from}::date, ${to}::date, 'Gia đình đi xa (mẫu)') returning id`,
    );
  await pause("2026-01-11", "2026-01-20");
  const [cancelled] = await pause("2026-03-01", "2026-03-05");
  await tx.execute(sql`update pause set status = 'cancelled' where id = ${cancelled.id}`);
  return { enrolmentId, studentId };
}

// ===== Who =======================================================================================
describe("who reads earned tuition (as iem_app)", () => {
  it("app_can_read_finance agrees with can(read, finance_reports) for every role and branch", async () => {
    const branches = [...A.branches, ...B.branches].map((b) => b.id);
    for (const role of ROLES) {
      const ctx = seeded(role);
      await inRollback(ctx, async (tx) => {
        for (const branchId of branches) {
          const db = await one<{ ok: boolean }>(tx, sql`select app_can_read_finance(${branchId}::uuid) as ok`);
          expect({ role, branchId, ok: can(ctx, "read", "finance_reports", branchId) }).toEqual({ role, branchId, ok: db.ok });
        }
      });
    }
  });

  it("sales, HR and teachers are refused (42501 earned_tuition_role); so are the portal and the system actor", async () => {
    for (const role of ["sales", "hr", "teacher"] as const) {
      await inRollback(seeded(role), async (tx) => {
        expect(await fails(tx, inputs(null, "2026-02-01", "2026-02-28"))).toMatchObject({ code: "42501", constraint: "earned_tuition_role" });
      });
    }
    await inRollback(seeded("owner"), async (tx) => {
      await as(tx, anonymousContext(A.id));
      expect(await fails(tx, inputs(null, "2026-02-01", "2026-02-28"))).toMatchObject({ code: "42501", constraint: "earned_tuition_role" });
    });
    let failure: PgFailure | undefined;
    await withSystemActor(
      A.id,
      async (tx) => {
        failure = await fails(tx, inputs(null, "2026-02-01", "2026-02-28"));
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    expect(failure).toMatchObject({ code: "42501", constraint: "earned_tuition_role" });
  });

  it("a branch manager reads branch 1 only (naming branch 2 returns nothing); the accountant both; another tenant nothing", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const s = await sessionScenario(tx);
      const m = await monthScenario(tx);

      await as(tx, seeded("branch_manager"));
      expect(seeded("branch_manager").branchIds).toEqual([B1]);
      const bm = await rows<Input>(tx, inputs(null, "2026-02-01", "2026-02-28"));
      expect(bm.length).toBeGreaterThan(0);
      expect(new Set(bm.map((r) => r.branch_id))).toEqual(new Set([B1]));
      expect(bm.some((r) => r.enrolment_id === s.enrolmentId)).toBe(true);
      expect(await rows<Input>(tx, inputs([B2], "2026-02-01", "2026-02-28"))).toEqual([]);

      await as(tx, seeded("accountant"));
      const acc = await rows<Input>(tx, inputs(seeded("accountant").branchIds, "2026-02-01", "2026-02-28"));
      expect(acc.some((r) => r.enrolment_id === s.enrolmentId)).toBe(true);
      expect(acc.some((r) => r.enrolment_id === m.enrolmentId)).toBe(true);

      await as(tx, seeded("owner", B));
      const other = await rows<Input>(tx, inputs(null, "2026-01-01", "2026-12-31"));
      expect(other.some((r) => r.enrolment_id === s.enrolmentId || r.enrolment_id === m.enrolmentId)).toBe(false);
      expect(await rows<Input>(tx, inputs([B1, B2], "2026-01-01", "2026-12-31"))).toEqual([]);
    });
  });

  it("checks its arguments (22023 earned_tuition_filter)", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const bad = { code: "22023", constraint: "earned_tuition_filter" };
      expect(await fails(tx, inputs(null, "2026-03-01", "2026-02-28"))).toMatchObject(bad);
      expect(await fails(tx, sql`select * from app_earned_tuition_inputs(null, null, '2026-02-28')`)).toMatchObject(bad);
      expect(await fails(tx, sql`select * from app_earned_tuition_inputs(array[null]::uuid[], '2026-02-01', '2026-02-28')`)).toMatchObject(bad);
    });
  });

  it("is an invoker function that only the app role may run", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const r = await one<{ definer: boolean; app: boolean; pub: boolean }>(
        tx,
        sql`select p.prosecdef as definer,
                   has_function_privilege('iem_app', p.oid, 'EXECUTE') as app,
                   coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE'), false) as pub
              from pg_proc p where p.proname = 'app_earned_tuition_inputs'`,
      );
      expect(r).toEqual({ definer: false, app: true, pub: false });
    });
  });
});

// ===== What ======================================================================================
describe("inputs of the earned-tuition rule", () => {
  it("counts present, late and unexcused absent by the session's local date; not excused, not cancelled sessions", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const s = await sessionScenario(tx);
      const jan = await inputOf(tx, s.enrolmentId, "2026-01-01", "2026-01-31");
      expect(jan).toMatchObject({
        branch_id: B1,
        billing_unit: "sessions",
        enrolment_status: "active",
        start_date: "2026-01-05",
        agreed_price_vnd: "10000000",
        sessions_purchased: 10,
        period_days: null,
        pauses: [],
        end_on: null,
        end_reason: null,
        attended_open: 0,
        attended_close: 3,
        expired_credits_open: 0,
        expired_credits_close: 0,
        paid_open_vnd: "0",
        paid_close_vnd: "4000000",
        released_open_vnd: "0",
        released_close_vnd: "0",
      });
      const feb = await inputOf(tx, s.enrolmentId, "2026-02-01", "2026-02-28");
      expect(feb).toMatchObject({ attended_open: 3, attended_close: 5, paid_open_vnd: "4000000", paid_close_vnd: "7000000" });
      // Not started by the end of the period and nothing paid by then: no row.
      expect(await inputOf(tx, s.enrolmentId, "2025-12-01", "2025-12-31")).toBeUndefined();
      // Not started yet but paid (Jan 03, start Jan 05): a row, the money received and not earned.
      expect(await inputOf(tx, s.enrolmentId, "2026-01-01", "2026-01-04")).toMatchObject({
        start_date: "2026-01-05",
        attended_close: 0,
        paid_open_vnd: "0",
        paid_close_vnd: "4000000",
      });
      // A voided payment counts nowhere.
      const [p] = await rows<{ id: string }>(tx, sql`select id from payment where enrolment_id = ${s.enrolmentId} and amount_vnd = 3000000`);
      await tx.execute(sql`select * from app_void_payment(${p.id}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      expect(await inputOf(tx, s.enrolmentId, "2026-02-01", "2026-02-28")).toMatchObject({ paid_close_vnd: "4000000" });
    });
  });

  it("without an enrolment's own count, the course length is used; without a price, the price is NULL", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const { enrolmentId } = await enrol(tx, { branchId: B1, courseId: STARTERS.id, start: "2026-01-05", price: null });
      const r = await inputOf(tx, enrolmentId, "2026-01-01", "2026-01-31");
      expect(r).toMatchObject({ agreed_price_vnd: null, sessions_purchased: STARTERS.sessionCount, paid_close_vnd: "0" });
    });
  });

  it("a transfer stops counting at its date and moves the money carried; the new enrolment gets it from that date", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const s = await sessionScenario(tx);
      const [t] = await rows<{ to_enrolment_id: string }>(
        tx,
        sql`select * from app_transfer_enrolment(${s.enrolmentId}::uuid, ${OTHER_B1.id}::uuid, null::uuid, '2026-02-05'::date,
              '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 4000000::bigint,
              null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`,
      );
      const feb = await inputOf(tx, s.enrolmentId, "2026-02-01", "2026-02-28");
      expect(feb).toMatchObject({
        end_on: "2026-02-05",
        end_reason: "transfer",
        attended_open: 3,
        attended_close: 4, // Feb 01 counts, Feb 09 is after the transfer
        paid_open_vnd: "4000000",
        paid_close_vnd: "5000000", // 4 + 3 - 2 carried out
        released_open_vnd: "0",
        released_close_vnd: "4000000",
      });
      // As of January the transfer had not happened: the money is still there.
      expect(await inputOf(tx, s.enrolmentId, "2026-01-01", "2026-01-31")).toMatchObject({
        end_on: "2026-02-05",
        attended_close: 3,
        paid_close_vnd: "4000000",
        released_close_vnd: "0",
      });
      const to = await inputOf(tx, t.to_enrolment_id, "2026-02-01", "2026-02-28");
      expect(to).toMatchObject({ start_date: "2026-02-05", paid_open_vnd: "0", paid_close_vnd: "2000000", end_on: null, attended_close: 0 });
    });
  });

  it("a course paid before it starts shows in the months before its start (PR #253 review)", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const { enrolmentId } = await enrol(tx, { branchId: B1, courseId: STARTERS.id, start: "2026-02-10", price: 10_000_000 });
      await tx.execute(pay(enrolmentId, 4_000_000, "2026-01-20"));
      expect(await inputOf(tx, enrolmentId, "2026-01-01", "2026-01-31")).toMatchObject({
        start_date: "2026-02-10",
        attended_open: 0,
        attended_close: 0,
        paid_open_vnd: "0",
        paid_close_vnd: "4000000",
        released_close_vnd: "0",
      });
      // Paid on Jan 20: as of Jan 19 nothing is held and the course has not started.
      expect(await inputOf(tx, enrolmentId, "2026-01-01", "2026-01-19")).toBeUndefined();
      expect(await inputOf(tx, enrolmentId, "2026-02-01", "2026-02-28")).toMatchObject({ paid_open_vnd: "4000000", paid_close_vnd: "4000000" });
    });
  });

  it("a branch transfer: a finance user holding only the new branch sees the money carried in (PR #253 review)", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const { enrolmentId } = await enrol(tx, { branchId: B1, courseId: STARTERS.id, start: "2026-01-05", price: 10_000_000, sessionsPurchased: 10 });
      await tx.execute(pay(enrolmentId, 4_000_000, "2026-01-03"));
      const [t] = await rows<{ transfer_id: string; to_enrolment_id: string }>(
        tx,
        sql`select * from app_transfer_enrolment(${enrolmentId}::uuid, ${STARTERS.id}::uuid, ${B2}::uuid, '2026-02-05'::date,
              '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 0::bigint,
              null::integer, 'Chuyển cơ sở theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`,
      );
      const ownerView = await inputOf(tx, t.to_enrolment_id, "2026-02-01", "2026-02-28");
      expect(ownerView).toMatchObject({ branch_id: B2, paid_open_vnd: "0", paid_close_vnd: "2000000" });
      // As of January the money had not moved yet.
      expect(await inputOf(tx, t.to_enrolment_id, "2026-01-01", "2026-01-31")).toBeUndefined();

      // The accountant narrowed to branch 2: `transfer` is not readable there (old branch only),
      // the 'in' amount row is, with its date; the figures match the owner's.
      await as(tx, { ...seeded("accountant"), branchIds: [B2] });
      expect(await rows(tx, sql`select 1 from transfer where id = ${t.transfer_id}`)).toEqual([]);
      expect(
        await rows(tx, sql`select direction, transfer_on::text, amount_vnd from transfer_amount where transfer_id = ${t.transfer_id}`),
      ).toEqual([{ direction: "in", transfer_on: "2026-02-05", amount_vnd: "2000000" }]);
      const b2View = await inputOf(tx, t.to_enrolment_id, "2026-02-01", "2026-02-28");
      expect(b2View).toEqual(ownerView);
      expect(await inputOf(tx, enrolmentId, "2026-02-01", "2026-02-28")).toBeUndefined();

      // And the old branch alone: the money carried out, dated by the transfer.
      await as(tx, { ...seeded("accountant"), branchIds: [B1] });
      expect(await inputOf(tx, enrolmentId, "2026-02-01", "2026-02-28")).toMatchObject({
        end_on: "2026-02-05",
        end_reason: "transfer",
        paid_open_vnd: "4000000",
        paid_close_vnd: "2000000",
      });
    });
  });

  it("transfer_amount.transfer_on always equals the transfer's date (FK)", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const r = await one<{ n: number }>(
        tx,
        sql`select count(*)::int as n from transfer_amount ta join transfer t on t.id = ta.transfer_id where ta.transfer_on <> t.transfer_on`,
      );
      expect(r.n).toBe(0);
      const fk = await one<{ def: string }>(
        tx,
        sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'transfer_amount_transfer_fk'`,
      );
      // 0053 widened it to the kind as well.
      expect(fk.def).toBe("FOREIGN KEY (tenant_id, transfer_id, transfer_on, kind) REFERENCES transfer(tenant_id, id, transfer_on, kind)");
    });
  });

  it("a month course: planned period, active pauses only; an ending refund stops it at its effective date and counts when paid back", async () => {
    await inRollback(seeded("owner"), async (tx) => {
      const m = await monthScenario(tx);
      const jan = await inputOf(tx, m.enrolmentId, "2026-01-01", "2026-01-31");
      expect(jan).toMatchObject({
        branch_id: B2,
        billing_unit: "months",
        sessions_purchased: null,
        period_days: 90,
        pauses: [{ startsOn: "2026-01-11", endsOn: "2026-01-20" }],
        end_on: null,
        paid_open_vnd: "0",
        paid_close_vnd: "9000000",
      });
      await setSetting(tx, "refunds.approval_required", false);
      await tx.execute(
        sql`select * from app_request_refund(${m.enrolmentId}::uuid, 3000000::bigint, 3000000::bigint, null::integer, true,
              '2026-02-15'::date, 'Gia đình chuyển nhà (mẫu)', 'cash', '2026-02-20T00:00:00+07:00'::timestamptz, ${randomUUID()}::uuid)`,
      );
      const feb = await inputOf(tx, m.enrolmentId, "2026-02-01", "2026-02-28");
      expect(feb).toMatchObject({
        enrolment_status: "finished",
        period_days: 90, // the planned period, not the end date the refund wrote
        end_on: "2026-02-15",
        end_reason: "refund",
        paid_open_vnd: "9000000",
        paid_close_vnd: "6000000",
        released_open_vnd: "0",
        released_close_vnd: "3000000",
      });
      // Paid back on Feb 20: as of Feb 19 the money is still held.
      expect(await inputOf(tx, m.enrolmentId, "2026-02-01", "2026-02-19")).toMatchObject({ paid_close_vnd: "9000000", released_close_vnd: "0" });
      // Month arithmetic: a course starting Jan 31 for 3 months ends before Apr 30 (89 days).
      const late = await enrol(tx, { branchId: B2, courseId: MONTHS.id, start: "2026-01-31", price: 9_000_000 });
      expect(await inputOf(tx, late.enrolmentId, "2026-01-01", "2026-01-31")).toMatchObject({ period_days: 89 });
    });
  });
});

// ===== Rollback of 0052 ==========================================================================
describe("rollback of 0052 (owner role, rolled back)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0052_earned_tuition.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0052_earned_tuition.sql"), "utf8");
  let pg: postgres.Sql;
  beforeAll(() => {
    pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await pg?.end({ timeout: 5 });
  });
  class Done extends Error {}

  it("runs down and up again", async () => {
    const fns = async (tx: postgres.TransactionSql) =>
      (
        await tx`select (select count(*)::int from pg_proc where proname in ('app_earned_tuition_inputs', 'app_can_read_finance'))
                      + (select count(*)::int from information_schema.columns
                          where table_name = 'transfer_amount' and column_name = 'transfer_on')
                      + (select count(*)::int from pg_proc
                          where proname = 'app_transfer_enrolment' and prosrc like '%transfer_on, enrolment_id, direction%') as n`
      )[0].n as number;
    let out: { before: number; down: number; up: number } | undefined;
    await pg
      .begin(async (tx) => {
        const before = await fns(tx);
        await tx.unsafe(DOWN_0060); // 0060's policy calls app_can_read_finance: newest first, as `pnpm db:rollback` would
        await tx.unsafe(downSql);
        const down = await fns(tx);
        await tx.unsafe(upSql);
        out = { before, down, up: await fns(tx) };
        throw new Done();
      })
      .catch((e) => {
        if (!(e instanceof Done)) throw e;
      });
    expect(out).toEqual({ before: 4, down: 0, up: 4 });
  });
});
