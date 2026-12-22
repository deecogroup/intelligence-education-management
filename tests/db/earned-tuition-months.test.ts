// Earned tuition for several month ends in one query (issue #323, migration 0103), against the
// seeded database as the APP role (iem_app). Every test runs in a rolled-back transaction.
// * Same result: for every month of the range, app_earned_tuition_inputs_months returns exactly the
//   rows app_earned_tuition_inputs (0052, body as of 0063) returns for that month, for the owner,
//   a branch manager and an accountant, with sessions across a month boundary in local time, an
//   excused and a cancelled session, a pause, an ending refund, a transfer, a payment before the
//   start and an expired make-up credit. getEarnedTuitionMonths() equals getEarnedTuition() month
//   by month.
// * Who: the same as app_earned_tuition_inputs (42501 earned_tuition_role for sales, HR, teachers,
//   the portal and the system actor; row security and app_can_read_finance limit branches and
//   tenants). Invoker function, executable by the app role only.
// * Arguments: first days of months in order, at most 24 months (22023 earned_tuition_filter).
// * Rollback of 0103: down and up again inside one transaction; ROLLBACK_0099 rolls it back first.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withSystemActor, withTenant } from "@/db/tenant";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { getEarnedTuition, getEarnedTuitionMonths } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0099, ROLLBACK_0099 } from "./rollback-0099";
import { DOWN_0103, REAPPLY_0103, ROLLBACK_0103, UP_0103 } from "./rollback-0103";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const STARTERS = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.length === 2)!;
const OTHER_B1 = rec.courses.find((c) => c.billingUnit === "sessions" && c.id !== STARTERS.id && c.branchIds.includes(B1))!;
const MONTHS = rec.courses.find((c) => c.billingUnit === "months")!;
const TEACHER_B1 = rec.schedule.teachers.find((t) => t.branchIds.includes(B1))!;

const staff = (role: StaffRole, t = A, branchIds?: string[]): StaffContext => {
  const u = t.users.find((x) => x.role === role)!;
  return {
    actorType: "user",
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds),
  };
};
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };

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
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: Q) => (await rows<T>(tx, q))[0];
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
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

const uuids = (ids: string[] | null) => (ids === null ? null : `{${ids.join(",")}}`);
const months = (branchIds: string[] | null, from: string, to: string) =>
  sql`select * from app_earned_tuition_inputs_months(${uuids(branchIds)}::uuid[], ${from}::date, ${to}::date)`;
const single = (branchIds: string[] | null, from: string) =>
  sql`select * from app_earned_tuition_inputs(${uuids(branchIds)}::uuid[], ${from}::date,
        (${from}::date + interval '1 month')::date - 1)`;
type Row = Record<string, unknown> & { month_from?: string; month_to?: string; enrolment_id: string };

/** First days of the months from `from` to `to` (YYYY-MM-DD). */
function monthStarts(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + 1))
    out.push(d.toISOString().slice(0, 10));
  return out;
}

/** Last day of the month starting on `start`. */
const monthEnd = (start: string) => {
  const [y, m] = start.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

let seq = 0;
const tag = () => `EM-${++seq}-${Date.now().toString(36)}`;
const pay = (enrolmentId: string, amount: number, day: string) =>
  sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${`${day}T00:00:00+07:00`}::timestamptz,
        'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`;

async function enrol(tx: Tx, o: { branchId: string; courseId: string; start: string; price: number; sessions?: number }) {
  const code = tag();
  const s = await one<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${o.branchId}, ${code}, ${`Học Viên Xu Hướng ${code} (Mẫu)`}) returning id`,
  );
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
        values (${A.id}, ${o.branchId}, ${s.id}, ${o.courseId}, ${o.start}::date, ${o.sessions ?? null}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${o.branchId}, ${e.id},
                               (select f.fee_vnd from course_fee f where f.course_id = ${o.courseId} and f.branch_id = ${o.branchId}),
                               ${o.price}, ${staff("owner").userId})`);
  return { enrolmentId: e.id, studentId: s.id };
}

/**
 * Data across Dec 2025 - Apr 2026 (as the owner), on top of the seed:
 * * sessions at branch 1 from Jan 5: present / late / absent / excused in January, a session on
 *   Feb 1 06:00 local (Jan 31 23:00 UTC), Feb 9 present, Mar 2 present on a session cancelled
 *   afterwards; paid Jan 3 and Feb 10; transferred on Feb 5 (money carried, price released);
 * * a month course at branch 2 from Jan 1, paid in full, paused Jan 11-20, ended by a refund
 *   effective Mar 15 and paid back Mar 20;
 * * a course at branch 1 paid in December 2025 that starts in April 2026;
 * * an expired excused make-up credit on a seeded mark (expired now, the current month).
 */
async function scenario(tx: Tx) {
  await as(tx, staff("owner"));
  const s = await enrol(tx, { branchId: B1, courseId: STARTERS.id, start: "2026-01-05", price: 10_000_000, sessions: 10 });
  const code = tag();
  const c = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
        values (${A.id}, ${B1}, ${STARTERS.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${TEACHER_B1.id}, '2026-01-05', 10) returning id`,
  );
  const ce = await one<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B1}, ${c.id}, ${s.enrolmentId}, ${s.studentId}, '2026-01-05') returning id`,
  );
  const marks: [string, string][] = [
    ["2026-01-05T18:00:00+07:00", "present"],
    ["2026-01-12T18:00:00+07:00", "late"],
    ["2026-01-19T18:00:00+07:00", "absent"],
    ["2026-01-26T18:00:00+07:00", "excused"],
    ["2026-02-01T06:00:00+07:00", "present"],
    ["2026-02-09T18:00:00+07:00", "present"],
    ["2026-03-02T18:00:00+07:00", "present"],
  ];
  const sessionIds: string[] = [];
  for (const [i, [at, status]] of marks.entries()) {
    const cs = await one<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
          values (${A.id}, ${B1}, ${c.id}, ${i + 1}, ${at}::timestamptz, ${at}::timestamptz + interval '90 minutes', ${TEACHER_B1.id}) returning id`,
    );
    await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                         values (${A.id}, ${B1}, ${cs.id}, ${c.id}, ${ce.id}, ${s.studentId}, ${status})`);
    sessionIds.push(cs.id);
  }
  await tx.execute(sql`update class_session set status = 'cancelled' where id = ${sessionIds[6]}`);
  await tx.execute(pay(s.enrolmentId, 4_000_000, "2026-01-03"));
  await tx.execute(pay(s.enrolmentId, 3_000_000, "2026-02-10"));
  const t = await one<{ to_enrolment_id: string }>(
    tx,
    sql`select * from app_transfer_enrolment(${s.enrolmentId}::uuid, ${OTHER_B1.id}::uuid, null::uuid, '2026-02-05'::date,
          '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 4000000::bigint,
          null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`,
  );

  const m = await enrol(tx, { branchId: B2, courseId: MONTHS.id, start: "2026-01-01", price: 9_000_000 });
  await tx.execute(pay(m.enrolmentId, 9_000_000, "2026-01-01"));
  await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
                       values (${A.id}, ${B2}, ${m.enrolmentId}, '2026-01-11', '2026-01-20', 'Gia đình đi xa (mẫu)')`);
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
  await tx.execute(
    sql`select * from app_request_refund(${m.enrolmentId}::uuid, 3000000::bigint, 3000000::bigint, null::integer, true,
          '2026-03-15'::date, 'Gia đình chuyển nhà (mẫu)', 'cash', '2026-03-20T00:00:00+07:00'::timestamptz, ${randomUUID()}::uuid)`,
  );

  const early = await enrol(tx, { branchId: B1, courseId: OTHER_B1.id, start: "2026-04-06", price: 5_000_000 });
  await tx.execute(pay(early.enrolmentId, 5_000_000, "2025-12-20"));

  // An expired excused make-up credit on a seeded present mark at branch 1 (expired_at = now).
  const mark = await one<{ id: string; enrolment_id: string; student_id: string; class_session_id: string }>(
    tx,
    sql`select a.id, ce.enrolment_id, a.student_id, a.class_session_id
          from attendance a
          join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
          join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
          join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
         where a.branch_id = ${B1} and a.status = 'present' and e.status = 'active' and cs.status <> 'cancelled'
           and not exists (select 1 from makeup_credit x where x.missed_class_session_id = a.class_session_id and x.student_id = a.student_id)
         order by a.id limit 1`,
  );
  await tx.execute(sql`update attendance set status = 'excused' where id = ${mark.id}`);
  const credit = await one<{ id: string }>(
    tx,
    sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind)
        values (${A.id}, ${B1}, ${mark.enrolment_id}, ${mark.student_id}, ${mark.class_session_id}, 'excused') returning id`,
  );
  await as(tx, SYSTEM);
  await tx.execute(sql`update makeup_credit set status = 'expired' where id = ${credit.id}`);
  await as(tx, staff("owner"));
  return { sessions: s.enrolmentId, transferredTo: t.to_enrolment_id, monthly: m.enrolmentId, early: early.enrolmentId, credited: mark.enrolment_id };
}

/**
 * Months from Dec 2025 to the current month (local), so the expired credit is in range. The function
 * takes at most 24 months, so the range stops at Nov 2027 once today is later than that.
 */
async function range(tx: Tx): Promise<{ from: string; to: string; current: string }> {
  const r = await one<{ to: string }>(
    tx,
    sql`select date_trunc('month', (now() at time zone (select time_zone from tenant where id = ${A.id}))::date)::date::text as to`,
  );
  const to = r.to < "2026-04-01" ? "2026-04-01" : r.to;
  return { from: "2025-12-01", to: to > "2027-11-01" ? "2027-11-01" : to, current: to };
}

const strip = (r: Row) => {
  const rest: Record<string, unknown> = { ...r };
  delete rest.month_from;
  delete rest.month_to;
  return rest;
};

// ===== Same result as the single-month function =================================================
describe("app_earned_tuition_inputs_months equals app_earned_tuition_inputs month by month", () => {
  it("for the owner, a branch manager and accountants, over the scenario and the seed", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const ids = await scenario(tx);
      const { from, to, current } = await range(tx);
      const starts = monthStarts(from, to);
      expect(starts.length).toBeLessThanOrEqual(24);
      const callers: [StaffContext, string[] | null][] = [
        [staff("owner"), null],
        [staff("owner"), [B2]],
        [staff("branch_manager"), null],
        [staff("accountant"), [B1, B2]],
        [staff("accountant", A, [B1]), [B1]],
      ];
      let compared = 0;
      for (const [c, branches] of callers) {
        await as(tx, c);
        const all = await rows<Row>(tx, months(branches, from, to));
        // Ordered by month, then branch and enrolment like the single-month function.
        expect(all.map((r) => r.month_from)).toEqual([...all.map((r) => r.month_from!)].sort());
        for (const start of starts) {
          const got = all.filter((r) => r.month_from === start);
          const want = await rows<Row>(tx, single(branches, start));
          expect(got.every((r) => r.month_to === monthEnd(start))).toBe(true);
          expect(got.map(strip)).toEqual(want);
          compared += want.length;
        }
        expect(all.length).toBe(
          (await Promise.all(starts.map((s) => rows<Row>(tx, single(branches, s))))).reduce((n, r) => n + r.length, 0),
        );
      }
      expect(compared).toBeGreaterThan(0);

      // The scenario rows are really in there (the comparison is not vacuous).
      await as(tx, staff("owner"));
      const all = await rows<Row>(tx, months(null, from, to));
      const at = (id: string, month: string) => all.find((r) => r.enrolment_id === id && r.month_from === month);
      expect(at(ids.sessions, "2026-01-01")).toMatchObject({ month_to: "2026-01-31", attended_open: 0, attended_close: 3 });
      expect(at(ids.sessions, "2026-02-01")).toMatchObject({
        attended_open: 3,
        attended_close: 4,
        end_reason: "transfer",
        paid_close_vnd: "5000000",
        released_close_vnd: "4000000",
      });
      expect(at(ids.sessions, "2026-03-01")).toMatchObject({ attended_open: 4, attended_close: 4 });
      expect(at(ids.transferredTo, "2026-01-01")).toBeUndefined();
      expect(at(ids.transferredTo, "2026-02-01")).toMatchObject({ paid_open_vnd: "0", paid_close_vnd: "2000000" });
      expect(at(ids.monthly, "2026-03-01")).toMatchObject({ end_reason: "refund", paid_close_vnd: "6000000", released_close_vnd: "3000000" });
      expect(at(ids.early, "2025-12-01")).toMatchObject({ paid_open_vnd: "0", paid_close_vnd: "5000000" });
      // The credit expired now, so it shows in the current month (the last of the range unless the range is capped).
      const nowRows = await rows<Row>(tx, months(null, current, current));
      const last = nowRows.filter((r) => r.enrolment_id === ids.credited).at(-1)!;
      expect(last.expired_credits_close).toBe(1);
      expect(last.expired_credits_open).toBe(0);
    });
  });

  it("getEarnedTuitionMonths equals getEarnedTuition for each month, oldest first", async () => {
    await inRollback(staff("owner"), async (tx) => {
      await scenario(tx);
      for (const c of [staff("owner"), staff("branch_manager"), staff("accountant")]) {
        const got = await getEarnedTuitionMonths(tx, c, { branchIds: c.branchIds, month: "2026-04", months: 5 });
        expect(got.map((r) => r.month)).toEqual(["2025-12", "2026-01", "2026-02", "2026-03", "2026-04"]);
        for (const r of got) expect(r).toEqual(await getEarnedTuition(tx, c, { branchIds: c.branchIds, month: r.month }));
        expect(got.at(-1)!.lines.length).toBeGreaterThan(0);
      }
      const dflt = await getEarnedTuitionMonths(tx, staff("owner"), { branchIds: [B1], month: "2026-02" });
      expect(dflt.map((r) => r.month)).toEqual(["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]);
    });
  });

  it("getEarnedTuitionMonths: refused like getEarnedTuition; empty branch list = empty months; bad input rejected", async () => {
    for (const role of ["sales", "hr", "teacher"] as const)
      await inRollback(staff(role), async (tx) => {
        await expect(getEarnedTuitionMonths(tx, staff(role), { branchIds: [], month: "2026-01" })).rejects.toBeInstanceOf(ForbiddenError);
        await expect(
          getEarnedTuitionMonths(tx, staff(role), { branchIds: staff(role).branchIds.slice(0, 1), month: "2026-01" }),
        ).rejects.toBeInstanceOf(ForbiddenError);
      });
    await inRollback(staff("branch_manager"), async (tx) => {
      await expect(getEarnedTuitionMonths(tx, staff("branch_manager"), { branchIds: [B2], month: "2026-01" })).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });
    await inRollback(staff("owner"), async (tx) => {
      const empty = await getEarnedTuitionMonths(tx, staff("owner"), { branchIds: [], month: "2026-03", months: 3 });
      expect(empty.map((r) => [r.month, r.from, r.to, r.lines.length])).toEqual([
        ["2026-01", "2026-01-01", "2026-01-31", 0],
        ["2026-02", "2026-02-01", "2026-02-28", 0],
        ["2026-03", "2026-03-01", "2026-03-31", 0],
      ]);
      for (const bad of [{ months: 0 }, { months: 25 }, { months: 1.5 }, { month: "2026-13" }])
        await expect(getEarnedTuitionMonths(tx, staff("owner"), { branchIds: [B1], month: "2026-03", ...bad })).rejects.toThrow();
      expect(await getEarnedTuitionMonths(tx, staff("owner"), { branchIds: [B1], month: "2026-03", months: 24 })).toHaveLength(24);
    });
  });
});

// ===== Who =======================================================================================
describe("who reads earned tuition for several months (as iem_app)", () => {
  it("sales, HR and teachers are refused (42501 earned_tuition_role); so are the portal and the system actor", async () => {
    const q = months(null, "2026-01-01", "2026-06-01");
    for (const role of ["sales", "hr", "teacher"] as const)
      await inRollback(staff(role), async (tx) => {
        expect(await fails(tx, q)).toMatchObject({ code: "42501", constraint: "earned_tuition_role" });
      });
    await inRollback(staff("owner"), async (tx) => {
      await as(tx, anonymousContext(A.id));
      expect(await fails(tx, q)).toMatchObject({ code: "42501", constraint: "earned_tuition_role" });
    });
    let failure: PgFailure | undefined;
    await withSystemActor(
      A.id,
      async (tx) => {
        failure = await fails(tx, q);
        throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    expect(failure).toMatchObject({ code: "42501", constraint: "earned_tuition_role" });
  });

  it("a branch manager reads branch 1 only (naming branch 2 returns nothing); another tenant reads nothing of this one", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const ids = await scenario(tx);
      await as(tx, staff("branch_manager"));
      expect(staff("branch_manager").branchIds).toEqual([B1]);
      const bm = await rows<Row>(tx, months(null, "2026-01-01", "2026-04-01"));
      expect(bm.length).toBeGreaterThan(0);
      expect(new Set(bm.map((r) => r.branch_id))).toEqual(new Set([B1]));
      expect(bm.some((r) => r.enrolment_id === ids.monthly)).toBe(false);
      expect(await rows<Row>(tx, months([B2], "2026-01-01", "2026-04-01"))).toEqual([]);

      await as(tx, staff("owner", B));
      const other = await rows<Row>(tx, months(null, "2025-12-01", "2026-11-01"));
      const mine = new Set(Object.values(ids));
      expect(other.some((r) => mine.has(r.enrolment_id))).toBe(false);
      expect(other.every((r) => B.branches.some((b) => b.id === r.branch_id))).toBe(true);
      expect(await rows<Row>(tx, months([B1, B2], "2025-12-01", "2026-11-01"))).toEqual([]);
    });
  });

  it("checks its arguments (22023 earned_tuition_filter); 24 months are allowed", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const bad = { code: "22023", constraint: "earned_tuition_filter" };
      expect(await fails(tx, months(null, "2026-03-01", "2026-02-01"))).toMatchObject(bad);
      expect(await fails(tx, months(null, "2026-01-02", "2026-02-01"))).toMatchObject(bad);
      expect(await fails(tx, months(null, "2026-01-01", "2026-02-28"))).toMatchObject(bad);
      expect(await fails(tx, months(null, "2024-01-01", "2026-01-01"))).toMatchObject(bad); // 25 months
      expect(await fails(tx, sql`select * from app_earned_tuition_inputs_months(null, null, '2026-02-01')`)).toMatchObject(bad);
      expect(
        await fails(tx, sql`select * from app_earned_tuition_inputs_months(array[null]::uuid[], '2026-01-01', '2026-02-01')`),
      ).toMatchObject(bad);
      const ok = await rows<Row>(tx, sql`select distinct month_from::text as month_from, month_to::text as month_to
                                           from app_earned_tuition_inputs_months(null, '2024-01-01', '2025-12-01')`);
      expect(ok.length).toBeLessThanOrEqual(24);
      const feb = await rows<Row>(tx, sql`select distinct month_to::text as month_to
                                            from app_earned_tuition_inputs_months(null, '2024-02-01', '2024-02-01')`);
      expect(feb.every((r) => r.month_to === "2024-02-29")).toBe(true);
    });
  });

  it("is an invoker function that only the app role may run", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const r = await one<{ definer: boolean; app: boolean; pub: boolean }>(
        tx,
        sql`select p.prosecdef as definer,
                   has_function_privilege('iem_app', p.oid, 'EXECUTE') as app,
                   coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a where a.privilege_type = 'EXECUTE'), false) as pub
              from pg_proc p where p.proname = 'app_earned_tuition_inputs_months'`,
      );
      expect(r).toEqual({ definer: false, app: true, pub: false });
    });
  });
});

// ===== Rollback ==================================================================================
describe("rollback of 0103 (drizzle/down/0103_earned_tuition_months.sql)", () => {
  class Done extends Error {}
  it("drops the function and the up file restores it; ROLLBACK_0099 rolls 0103 back first", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const fns = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ months: number; single: number }[]>`
          select (select count(*)::int from pg_proc where proname = 'app_earned_tuition_inputs_months') as months,
                 (select count(*)::int from pg_proc where proname = 'app_earned_tuition_inputs') as single`
      )[0];
    let out: Record<string, { months: number; single: number }> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await fns(tx);
        await dropAuditRowsOutside(tx, DOWN_0103); // 0103 restores no audit list: nothing to remove
        await tx.unsafe(DOWN_0103);
        const down = await fns(tx);
        await tx.unsafe(UP_0103);
        const up = await fns(tx);
        await tx.unsafe(ROLLBACK_0103);
        const again = await fns(tx);
        await tx.unsafe(REAPPLY_0103);
        await tx.unsafe(ROLLBACK_0099);
        const at0097 = await fns(tx);
        await tx.unsafe(REAPPLY_0099);
        out = { before, down, up, again, at0097, last: await fns(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out).toEqual({
      before: { months: 1, single: 1 },
      down: { months: 0, single: 1 },
      up: { months: 1, single: 1 },
      again: { months: 0, single: 1 },
      at0097: { months: 0, single: 1 },
      last: { months: 1, single: 1 },
    });
    expect(ROLLBACK_0099.startsWith(`${ROLLBACK_0103}\n`)).toBe(true);
    expect(REAPPLY_0099.endsWith(`\n${REAPPLY_0103}`)).toBe(true);
  });
});
