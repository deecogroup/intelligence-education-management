// getEarnedTuition() end to end (issue #124, migration 0052) as the APP role with fake data. Every
// case runs in a rolled-back transaction; nothing is committed.
// * Who: owner, branch manager and accountant of the named branches; sales, HR and teachers get a
//   ForbiddenError before any query; a branch manager naming another branch is refused.
// * What: sessions and months scenarios (mid-month attendance, pause, ending refund, transfer),
//   the shared rounding setting, totals equal to line sums, months adding up to the cumulative.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { getEarnedTuition, type EarnedTuitionLine } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const courses = A.records.courses;
const STARTERS = courses.find(
  (c) =>
    c.billingUnit === "sessions" &&
    c.branchIds.includes(B1) &&
    c.branchIds.length === 2,
)!;
const OTHER_B1 = courses.find(
  (c) =>
    c.billingUnit === "sessions" &&
    c.id !== STARTERS.id &&
    c.branchIds.includes(B1),
)!;
const MONTHS = courses.find((c) => c.billingUnit === "months")!;
const TEACHER_B1 = A.records.schedule.teachers.find((t) =>
  t.branchIds.includes(B1),
)!;

const ctx = (role: StaffRole): StaffContext => {
  const u = A.users.find((x) => x.role === role)!;
  return {
    actorType: "user",
    tenantId: A.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds,
  };
};

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(
  c: StaffContext,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) =>
  (await tx.execute(q)) as unknown as T[];
let seq = 0;
const tag = () => `ES-${++seq}-${Date.now().toString(36)}`;
const pay = (enrolmentId: string, amount: number, day: string) =>
  sql`select * from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash', ${`${day}T00:00:00+07:00`}::timestamptz,
        'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`;

async function enrol(
  tx: Tx,
  o: {
    branchId: string;
    courseId: string;
    start: string;
    price: number | null;
    sessionsPurchased?: number;
  },
) {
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
  if (o.price !== null)
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                         values (${A.id}, ${o.branchId}, ${e.id},
                                 (select f.fee_vnd from course_fee f where f.course_id = ${o.courseId} and f.branch_id = ${o.branchId}),
                                 ${o.price}, ${ctx("owner").userId})`);
  return { enrolmentId: e.id, studentId: s.id };
}

/** 10 sessions for 10 000 000 at branch 1: 3 used in January, 2 more in February; paid 4M (Jan 3) and 3M (Feb 10). */
async function sessionScenario(
  tx: Tx,
  price: number | null = 10_000_000,
  sessionsPurchased = 10,
) {
  const { enrolmentId, studentId } = await enrol(tx, {
    branchId: B1,
    courseId: STARTERS.id,
    start: "2026-01-05",
    price,
    sessionsPurchased,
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
    ["2026-02-02T18:00:00+07:00", "present"],
    ["2026-02-09T18:00:00+07:00", "present"],
  ];
  for (const [i, [at, status]] of marks.entries()) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
          values (${A.id}, ${B1}, ${c.id}, ${i + 1}, ${at}::timestamptz, ${at}::timestamptz + interval '90 minutes', ${TEACHER_B1.id}) returning id`,
    );
    await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                         values (${A.id}, ${B1}, ${s.id}, ${c.id}, ${ce.id}, ${studentId}, ${status})`);
  }
  await tx.execute(pay(enrolmentId, 4_000_000, "2026-01-03"));
  await tx.execute(pay(enrolmentId, 3_000_000, "2026-02-10"));
  return { enrolmentId };
}

/** Three months from Jan 1 for 9 000 000 (90 days) at branch 2, paid in full Jan 1, paused Jan 11-20. */
async function monthScenario(tx: Tx) {
  const { enrolmentId } = await enrol(tx, {
    branchId: B2,
    courseId: MONTHS.id,
    start: "2026-01-01",
    price: 9_000_000,
  });
  await tx.execute(pay(enrolmentId, 9_000_000, "2026-01-01"));
  await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
                       values (${A.id}, ${B2}, ${enrolmentId}, '2026-01-11', '2026-01-20', 'Gia đình đi xa (mẫu)')`);
  return { enrolmentId };
}

const line = (lines: EarnedTuitionLine[], id: string) =>
  lines.find((l) => l.enrolmentId === id);
const sum = (
  lines: EarnedTuitionLine[],
  k:
    | "earnedInPeriodVnd"
    | "earnedToDateVnd"
    | "paidVnd"
    | "receivedNotEarnedVnd"
    | "earnedNotPaidVnd",
) => lines.filter((l) => !l.noPrice).reduce((s, l) => s + (l[k] ?? 0), 0);

describe("getEarnedTuition", () => {
  it("is refused for sales, HR and teachers (ForbiddenError, no query) and for a branch the manager does not hold", async () => {
    for (const role of ["sales", "hr", "teacher"] as const)
      await inRollback(ctx(role), async (tx) => {
        await expect(
          getEarnedTuition(tx, ctx(role), {
            branchIds: ctx(role).branchIds.slice(0, 1),
            month: "2026-01",
          }),
        ).rejects.toBeInstanceOf(ForbiddenError);
      });
    await inRollback(ctx("branch_manager"), async (tx) => {
      await expect(
        getEarnedTuition(tx, ctx("branch_manager"), {
          branchIds: [B2],
          month: "2026-01",
        }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  it("an empty branch list is still refused for HR and teachers (AC6)", async () => {
    for (const role of ["hr", "teacher", "sales"] as const)
      await inRollback(ctx(role), async (tx) => {
        await expect(
          getEarnedTuition(tx, ctx(role), { branchIds: [], month: "2026-01" }),
        ).rejects.toBeInstanceOf(ForbiddenError);
      });
  });

  it("an empty branch list returns an empty report; a bad month is rejected", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const r = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [],
        month: "2026-02",
      });
      expect(r).toMatchObject({
        month: "2026-02",
        from: "2026-02-01",
        to: "2026-02-28",
        lines: [],
        rounding: { unitVnd: 1, mode: "nearest" },
      });
      expect(r.totals.lineCount).toBe(0);
      await expect(
        getEarnedTuition(tx, ctx("owner"), {
          branchIds: [B1],
          month: "2026-13",
        }),
      ).rejects.toThrow();
    });
  });

  it("sessions: earned per month, received-not-earned, and the months add up", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await sessionScenario(tx);
      const jan = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B1],
        month: "2026-01",
      });
      const feb = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B1],
        month: "2026-02",
      });
      expect(jan.to).toBe("2026-01-31");
      expect(line(jan.lines, s.enrolmentId)).toMatchObject({
        sessionsUsed: 3,
        earnedInPeriodVnd: 3_000_000,
        earnedToDateVnd: 3_000_000,
        paidVnd: 4_000_000,
        receivedNotEarnedVnd: 1_000_000,
        earnedNotPaidVnd: 0,
      });
      expect(line(feb.lines, s.enrolmentId)).toMatchObject({
        sessionsUsed: 5,
        earnedInPeriodVnd: 2_000_000,
        earnedToDateVnd: 5_000_000,
        paidVnd: 7_000_000,
        receivedNotEarnedVnd: 2_000_000,
      });
      for (const r of [jan, feb]) {
        expect(r.totals.earnedInPeriodVnd).toBe(
          sum(r.lines, "earnedInPeriodVnd"),
        );
        expect(r.totals.receivedNotEarnedVnd).toBe(
          sum(r.lines, "receivedNotEarnedVnd"),
        );
        expect(r.totals.lineCount).toBe(r.lines.length);
        expect(r.byBranch[B1].earnedToDateVnd).toBe(
          sum(r.lines, "earnedToDateVnd"),
        );
      }
    });
  });

  it("months: a pause reduces the days; the accountant reads both branches", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const m = await monthScenario(tx);
      const jan = await getEarnedTuition(tx, ctx("accountant"), {
        branchIds: [B1, B2],
        month: "2026-01",
      });
      expect(line(jan.lines, m.enrolmentId)).toMatchObject({
        earnedInPeriodVnd: 2_100_000,
        paidVnd: 9_000_000,
        receivedNotEarnedVnd: 6_900_000,
      });
      const feb = await getEarnedTuition(tx, ctx("accountant"), {
        branchIds: [B2],
        month: "2026-02",
      });
      expect(line(feb.lines, m.enrolmentId)).toMatchObject({
        earnedInPeriodVnd: 2_800_000,
        earnedToDateVnd: 4_900_000,
      });
      expect(Object.keys(feb.byBranch)).toEqual([B2]);
    });
  });

  it("an ending refund stops earning and caps at what is still owed", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const m = await monthScenario(tx);
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await tx.execute(
        sql`select * from app_request_refund(${m.enrolmentId}::uuid, 3000000::bigint, 3000000::bigint, null::integer, true,
              '2026-02-15'::date, 'Gia đình chuyển nhà (mẫu)', 'cash', '2026-02-20T00:00:00+07:00'::timestamptz, ${randomUUID()}::uuid)`,
      );
      const feb = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B2],
        month: "2026-02",
      });
      const l = line(feb.lines, m.enrolmentId)!;
      // Jan 21 days + Feb 1-14 = 35 days = 3 500 000 (price 9M, released 3M: cap 6M not reached).
      expect(l).toMatchObject({
        endOn: "2026-02-15",
        endReason: "refund",
        earnedToDateVnd: 3_500_000,
        earnedInPeriodVnd: 1_400_000,
        paidVnd: 6_000_000,
        receivedNotEarnedVnd: 2_500_000,
      });
      const mar = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B2],
        month: "2026-03",
      });
      expect(line(mar.lines, m.enrolmentId)).toMatchObject({
        earnedInPeriodVnd: 0,
        earnedToDateVnd: 3_500_000,
        receivedNotEarnedVnd: 2_500_000,
      });
    });
  });

  it("a transfer ends the old enrolment; the new one holds the carried money as received-not-earned", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await sessionScenario(tx);
      const [t] = await rows<{ to_enrolment_id: string }>(
        tx,
        sql`select * from app_transfer_enrolment(${s.enrolmentId}::uuid, ${OTHER_B1.id}::uuid, null::uuid, '2026-02-05'::date,
              '2026-02-05'::date, null::integer, null::bigint, null::uuid, 2000000::bigint, 4000000::bigint,
              null::integer, 'Chuyển theo nguyện vọng (mẫu)', ${randomUUID()}::uuid)`,
      );
      const feb = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B1],
        month: "2026-02",
      });
      // Attendance of Feb 2 counts, Feb 9 is after the transfer: 4 used; 4M of the price released.
      expect(line(feb.lines, s.enrolmentId)).toMatchObject({
        endReason: "transfer",
        sessionsUsed: 4,
        earnedToDateVnd: 4_000_000,
        paidVnd: 5_000_000,
      });
      expect(line(feb.lines, t.to_enrolment_id)).toMatchObject({
        earnedToDateVnd: 0,
        paidVnd: 2_000_000,
        receivedNotEarnedVnd: 2_000_000,
      });
    });
  });

  it("no price: kept (active in the month), counted, left out of the amounts", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const { enrolmentId } = await enrol(tx, {
        branchId: B1,
        courseId: STARTERS.id,
        start: "2026-01-05",
        price: null,
      });
      const r = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B1],
        month: "2026-01",
      });
      expect(line(r.lines, enrolmentId)).toMatchObject({
        noPrice: true,
        earnedToDateVnd: null,
        receivedNotEarnedVnd: null,
      });
      expect(r.totals.noPriceCount).toBe(
        r.lines.filter((l) => l.noPrice).length,
      );
      expect(r.totals.noPriceCount).toBeGreaterThan(0);
    });
  });

  it("uses the center's rounding setting and still sums line figures exactly", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const s = await sessionScenario(tx, 10_000_000, 7); // 3 of 7 sessions = 4 285 714.28
      const setting = (key: string, value: unknown) =>
        tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
      await setting("money.rounding_unit_vnd", 1000);
      await setting("money.rounding_mode", "up");
      const r = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B1],
        month: "2026-01",
      });
      expect(r.rounding).toEqual({ unitVnd: 1000, mode: "up" });
      expect(line(r.lines, s.enrolmentId)).toMatchObject({
        earnedToDateVnd: 4_286_000,
        sessionsUsed: 3,
      });
      await setting("money.rounding_mode", "down");
      const down = await getEarnedTuition(tx, ctx("owner"), {
        branchIds: [B1],
        month: "2026-01",
      });
      expect(line(down.lines, s.enrolmentId)).toMatchObject({
        earnedToDateVnd: 4_285_000,
      });
      // The last session earns exactly the price whatever the rule: 7 of 7.
      expect(down.totals.earnedToDateVnd).toBe(
        sum(down.lines, "earnedToDateVnd"),
      );
      expect(r.totals.earnedToDateVnd).toBe(sum(r.lines, "earnedToDateVnd"));
    });
  });
});
