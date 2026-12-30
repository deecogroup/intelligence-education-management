// Early renewal follows the real end of a course (issue #638, migration 0176; defaults rows 137, 337):
// month courses by their end after pauses, courses sold by sessions by the lessons left (setting
// promotions.early_renewal_sessions_left). The conditions, the discount guard, the price calculator, the
// renewal offer, recorded prices, tenants, and the rollback. Rolled-back transactions on the seeded
// database as the APP role (the owner role where a migration is rolled back); generated, fake data.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getPlannedEnd } from "@/features/pauses/service";
import { quotePrice } from "@/features/pricing/service";
import { renewalOffer } from "@/features/renewals/offer";
import { readRenewalOfferInputs } from "@/features/renewals/offer-read";
import { DEFAULT_VND_ROUNDING } from "@/lib/money/round-core";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0175, REAPPLY_0175, ROLLBACK_0175, UP_0175 } from "./rollback-0175";
import { REAPPLY_0176, ROLLBACK_0176 } from "./rollback-0176";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Staff = RequestContext & { userId: string; role: StaffRole; branchIds: string[] };
const staff = (role: StaffRole): Staff => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};
const SESSIONS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.length === 2)!;
const MONTHS = A.records.courses.find((c) => c.billingUnit === "months")!; // 3 months, branch 2 only
const N_KEY = "promotions.early_renewal_sessions_left";
const EXTEND_KEY = "pauses.extend_month_courses";

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>, via: "app" | "owner" = "app"): Promise<T> {
  let out: T | undefined;
  await withTenant(
    staff("owner"),
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    via === "owner" ? owner.db : app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
type Q = ReturnType<typeof sql>;
const rows = async <T,>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const one = async <T,>(tx: Tx, q: Q) => (await rows<T>(tx, q))[0];
async function constraintOf(tx: Tx, q: Q): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return null;
  } catch (e) {
    const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return c.constraint_name || c.code || "?";
  }
}

const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const todayOf = async (tx: Tx) => (await one<{ d: string }>(tx, sql`select app_tenant_today()::text as d`)).d;
const setting = (tx: Tx, key: string, value: unknown, tenantId = A.id) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${tenantId}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

async function student(tx: Tx, branchId: string): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"RE-" + id.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  return id;
}
async function enrolment(tx: Tx, o: { studentId: string; branchId: string; courseId?: string; start: string; end?: string | null; lessons?: number }): Promise<string> {
  const months = o.courseId === MONTHS.id;
  return (
    await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status)
          values (${A.id}, ${o.branchId}, ${o.studentId}, ${o.courseId ?? SESSIONS.id}, ${o.start}, ${o.end ?? null}, ${months ? null : (o.lessons ?? 24)}, 'active') returning id`,
    )
  ).id;
}
const pause = async (tx: Tx, branchId: string, enrolmentId: string, from: string, to: string) =>
  (
    await one<{ id: string }>(
      tx,
      sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
          values (${A.id}, ${branchId}, ${enrolmentId}, ${from}, ${to}, 'Việc gia đình (mẫu)') returning id`,
    )
  ).id;
async function earlyPromotion(tx: Tx, window = 7): Promise<string> {
  const p = await one<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
        values (${A.id}, 'Gia hạn sớm (mẫu)', 'early_renewal', ${window}, 'amount', 100000, '2026-01-01', true, 'active', true) returning id`,
  );
  for (const b of [B1, B2]) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${b})`);
  return p.id;
}
type Current = { id: string | null; ends: string | null; open: string | null };
const currentOf = (tx: Tx, studentId: string, asOf: string | null = null) =>
  one<Current>(tx, sql`select current_enrolment_id as id, current_ends_on::text as ends, current_open_from::text as open from app_promotion_conditions(${studentId}::uuid, ${asOf}::date)`);
const NONE: Current = { id: null, ends: null, open: null };
/** Whether the automatic selection ticks the promotion today, and the first and last day it shows. */
async function quoted(tx: Tx, studentId: string, promotionId: string, role: StaffRole = "owner") {
  const r = await quotePrice({ tx }, staff(role), { studentId, courseId: SESSIONS.id });
  if (!r.ok) throw new Error(r.error.code);
  const option = r.data.quote!.options.find((o) => o.promotionId === promotionId)!;
  const c = option.condition;
  return { auto: r.data.autoSelectedIds.includes(promotionId), opens: c?.kind === "early_renewal" ? c.windowOpensOn : null, ends: c?.kind === "early_renewal" ? c.endsOn : null };
}
/** A new enrolment with a revision-1 price and, unless refused, its early-renewal line. */
async function price(tx: Tx, studentId: string, branchId: string, promotionId: string, cond: string | null, payBy: string | null) {
  const id = await enrolment(tx, { studentId, branchId, start: "2027-03-01" });
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${branchId}, ${id}, 1, ${SESSIONS.feeVnd}, ${SESSIONS.feeVnd - 100_000})`);
  const refused = await constraintOf(
    tx,
    sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd, condition_enrolment_id, pay_by)
        values (${A.id}, ${branchId}, ${id}, 1, ${promotionId}, 100000, ${cond}::uuid, ${payBy}::date)`,
  );
  return { id, refused };
}

/** A month course (3 months, branch 2) ending `endIn` days from today before any pause (month ends may clamp it a little earlier). */
async function monthCourse(tx: Tx, endIn: number) {
  const t = await todayOf(tx);
  const d = await one<{ start: string; ends: string }>(
    tx,
    sql`select s::text as start, ((s + interval '3 months')::date - 1)::text as ends from (select (${plusDays(t, endIn + 1)}::date - interval '3 months')::date as s) x`,
  );
  const studentId = await student(tx, B2);
  const id = await enrolment(tx, { studentId, branchId: B2, courseId: MONTHS.id, start: d.start });
  return { t, studentId, id, ends: d.ends, start: d.start };
}

describe("month courses: the window follows the end after pauses (AC1-AC3)", () => {
  it("after the original end but inside the window before the extended end: applies, in the quote and in the guard", async () => {
    const r = await inRollback(async (tx) => {
      const f = await monthCourse(tx, -2); // the original end is over
      const promo = await earlyPromotion(tx, 7);
      const before = await currentOf(tx, f.studentId);
      await pause(tx, B2, f.id, plusDays(f.t, -30), plusDays(f.t, -25)); // 6 days
      const ends = plusDays(f.ends, 6);
      const planned = await getPlannedEnd(tx, f.id);
      const now = await currentOf(tx, f.studentId);
      await setRequestContext(tx, staff("sales"));
      const quote = await quoted(tx, f.studentId, promo, "sales");
      const wrongDay = await price(tx, f.studentId, B2, promo, f.id, f.ends);
      const saved = await price(tx, f.studentId, B2, promo, f.id, ends);
      return { f, ends, before, planned, now, quote, wrongDay, saved, after: await currentOf(tx, f.studentId, plusDays(ends, 1)) };
    });
    expect(r.before).toEqual(NONE);
    expect(r.planned!.plannedEnd).toBe(r.ends); // the end the pause card shows
    expect(r.now).toEqual({ id: r.f.id, ends: r.ends, open: null });
    expect(r.quote).toEqual({ auto: true, opens: plusDays(r.ends, -7), ends: r.ends });
    expect(r.wrongDay.refused).toBe("enrolment_discount_condition_not_met");
    expect(r.saved.refused).toBeNull();
    expect(r.after).toEqual(NONE);
  });

  it("before the window of the extended end: the original end no longer opens it; several pauses add up, a cancelled one does not", async () => {
    const r = await inRollback(async (tx) => {
      const f = await monthCourse(tx, 3);
      const promo = await earlyPromotion(tx, 7);
      const before = await quoted(tx, f.studentId, promo);
      await pause(tx, B2, f.id, plusDays(f.t, -30), plusDays(f.t, -21)); // 10 days
      const second = await pause(tx, B2, f.id, plusDays(f.t, -15), plusDays(f.t, -11)); // 5 days
      const both = await quoted(tx, f.studentId, promo);
      const refused = await price(tx, f.studentId, B2, promo, f.id, plusDays(f.ends, 15));
      await tx.execute(sql`update pause set status = 'cancelled' where id = ${second}`);
      return { f, before, both, refused: refused.refused, one: await currentOf(tx, f.studentId) };
    });
    expect(r.before).toEqual({ auto: true, opens: plusDays(r.f.ends, -7), ends: r.f.ends });
    expect(r.both).toEqual({ auto: false, opens: plusDays(r.f.ends, 8), ends: plusDays(r.f.ends, 15) });
    expect(r.refused).toBe("enrolment_discount_condition_not_met");
    expect(r.one.ends).toBe(plusDays(r.f.ends, 10));
  });

  it("no pause, or the setting off: the end stays; a stored end date moves like on the pause card; a sessions course's stored end never moves", async () => {
    const r = await inRollback(async (tx) => {
      const f = await monthCourse(tx, 3);
      const none = await currentOf(tx, f.studentId);
      await pause(tx, B2, f.id, plusDays(f.t, -30), plusDays(f.t, -21));
      await setting(tx, EXTEND_KEY, false);
      const off = await currentOf(tx, f.studentId);
      const offPlanned = (await getPlannedEnd(tx, f.id))!.plannedEnd;
      await setting(tx, EXTEND_KEY, true);
      const s2 = await student(tx, B2);
      const stored = await enrolment(tx, { studentId: s2, branchId: B2, courseId: MONTHS.id, start: f.start, end: plusDays(f.t, 1) });
      await pause(tx, B2, stored, plusDays(f.t, -9), plusDays(f.t, -6));
      const s3 = await student(tx, B2);
      const sessions = await enrolment(tx, { studentId: s3, branchId: B2, start: f.start, end: plusDays(f.t, 1) });
      await pause(tx, B2, sessions, plusDays(f.t, -9), plusDays(f.t, -6));
      return { f, none, off, offPlanned, stored: await currentOf(tx, s2), storedPlanned: (await getPlannedEnd(tx, stored))!.plannedEnd, sessions: await currentOf(tx, s3) };
    });
    expect(r.none.ends).toBe(r.f.ends);
    expect(r.off.ends).toBe(r.f.ends);
    expect(r.offPlanned).toBe(r.f.ends);
    expect(r.stored.ends).toBe(plusDays(r.f.t, 5));
    expect(r.storedPlanned).toBe(r.stored.ends);
    expect(r.sessions).toMatchObject({ ends: plusDays(r.f.t, 1), open: null });
  });

  it("paused today: no early renewal however late the extended end (AC7)", async () => {
    const r = await inRollback(async (tx) => {
      const f = await monthCourse(tx, -1);
      await pause(tx, B2, f.id, plusDays(f.t, -5), plusDays(f.t, 1));
      return { ends: f.ends, today: await currentOf(tx, f.studentId), after: await currentOf(tx, f.studentId, plusDays(f.t, 2)) };
    });
    expect(r.today).toEqual(NONE);
    expect(r.after.ends).toBe(plusDays(r.ends, 7));
  });
});

/**
 * A sessions enrolment at branch 2 with `lessons` bought and its own class: lessons on past days
 * (-14, -12, -10, ...) all marked present, and lessons on the `ahead` days.
 */
async function lessonsCourse(tx: Tx, o: { lessons: number; past: number; ahead: number[]; end?: string }) {
  const t = await todayOf(tx);
  const studentId = await student(tx, B2);
  const id = await enrolment(tx, { studentId, branchId: B2, start: plusDays(t, -20), lessons: o.lessons, end: o.end });
  const cls = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
        values (${A.id}, ${B2}, ${SESSIONS.id}, ${`RE-${randomUUID().slice(0, 8)}`}, 'Lớp mẫu', ${plusDays(t, -20)}, 12, 'open') returning id`,
  );
  const place = await one<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B2}, ${cls.id}, ${id}, ${studentId}, ${plusDays(t, -20)}) returning id`,
  );
  let seq = 0;
  const lesson = async (offset: number) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
            values (${A.id}, ${B2}, ${cls.id}, ${++seq}, (${plusDays(t, offset)}::date + time '18:00') at time zone 'Asia/Ho_Chi_Minh',
                    (${plusDays(t, offset)}::date + time '19:30') at time zone 'Asia/Ho_Chi_Minh') returning id`,
      )
    ).id;
  const mark = (sessionId: string, status = "present") =>
    tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                   values (${A.id}, ${B2}, ${sessionId}, ${cls.id}, ${place.id}, ${studentId}, ${status})`);
  const past: string[] = [];
  for (let i = 0; i < o.past; i++) {
    past.push(await lesson(-14 + i * 2));
    await mark(past[i]);
  }
  const ahead: string[] = [];
  for (const d of o.ahead) ahead.push(await lesson(d));
  return { t, studentId, id, past, ahead, mark };
}
const cancel = (tx: Tx, sessionId: string) => tx.execute(sql`update class_session set status = 'cancelled' where id = ${sessionId}`);

describe("courses sold by sessions: open when N lessons or fewer are left (AC4-AC6)", () => {
  it("N not set: no early renewal; N set: open at N lessons left whatever the promotion's days, not at N + 1", async () => {
    const r = await inRollback(async (tx) => {
      const f = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [7, 14, 21] }); // 3 left, the last in 21 days
      const promo = await earlyPromotion(tx, 7);
      const unset = [await currentOf(tx, f.studentId), await quoted(tx, f.studentId, promo)] as const;
      await setting(tx, N_KEY, null);
      const empty = await currentOf(tx, f.studentId);
      await setting(tx, N_KEY, 2);
      const two = await currentOf(tx, f.studentId);
      await setting(tx, N_KEY, 3);
      const three = await currentOf(tx, f.studentId);
      await setRequestContext(tx, staff("sales"));
      const quote = await quoted(tx, f.studentId, promo, "sales");
      const saved = await price(tx, f.studentId, B2, promo, f.id, plusDays(f.t, 21));
      return { f, unset, empty, two, three, quote, saved: saved.refused };
    });
    expect(r.unset).toEqual([NONE, { auto: false, opens: null, ends: null }]);
    expect(r.empty).toEqual(NONE);
    expect(r.two).toEqual(NONE);
    expect(r.three).toEqual({ id: r.f.id, ends: plusDays(r.f.t, 21), open: r.f.t });
    expect(r.quote).toEqual({ auto: true, opens: r.f.t, ends: plusDays(r.f.t, 21) });
    expect(r.saved).toBeNull();
  });

  it("real progress: a cancelled lesson uses nothing, a moved lesson counts on its new day, an excused one is still left", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await lessonsCourse(tx, { lessons: 5, past: 3, ahead: [2, 9, 16] }); // 2 left: the lessons in 2 and 9 days
      const start = await currentOf(tx, f.studentId);
      await cancel(tx, f.ahead[0]); // still 2 left, now the lessons in 9 and 16 days
      const cancelled = await currentOf(tx, f.studentId);
      await tx.execute(sql`update class_session set starts_at = starts_at + interval '3 days', ends_at = ends_at + interval '3 days' where id = ${f.ahead[2]}`);
      const moved = await currentOf(tx, f.studentId);
      await tx.execute(sql`update attendance set status = 'excused' where class_session_id = ${f.past[2]}`);
      const excused = await currentOf(tx, f.studentId); // 3 left
      return { f, start, cancelled, moved, excused };
    });
    expect(r.start).toMatchObject({ id: r.f.id, ends: plusDays(r.f.t, 9) });
    expect(r.cancelled).toMatchObject({ id: r.f.id, ends: plusDays(r.f.t, 16) });
    expect(r.moved).toMatchObject({ id: r.f.id, ends: plusDays(r.f.t, 19) });
    expect(r.excused).toEqual(NONE);
  });

  it("no lesson left: open through today, the day of its last mark, then over (0180); fewer lessons planned than left: the last planned one; none planned: today; a stored end date is kept, and past it nothing", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 5);
      const t = await todayOf(tx);
      const done = await lessonsCourse(tx, { lessons: 3, past: 3, ahead: [4] });
      const few = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [4] });
      const none = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [] });
      const dated = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [4], end: plusDays(t, 40) });
      const past = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [4], end: plusDays(t, -1) });
      const at = (f: { studentId: string }) => currentOf(tx, f.studentId);
      return { t, done: await at(done), doneNext: await currentOf(tx, done.studentId, plusDays(t, 1)), few: await at(few), none: await at(none), dated: await at(dated), past: await at(past) };
    });
    expect(r.done).toMatchObject({ ends: r.t, open: r.t });
    expect(r.doneNext).toEqual(NONE);
    expect(r.few).toMatchObject({ ends: plusDays(r.t, 4), open: r.t });
    expect(r.none).toMatchObject({ ends: r.t, open: r.t });
    expect(r.dated).toMatchObject({ ends: plusDays(r.t, 40), open: r.t });
    expect(r.past).toEqual(NONE);
  });

  it("a pause ahead freezes its lessons: the last day skips them; paused today: none, and another course of the student still qualifies (AC7)", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await lessonsCourse(tx, { lessons: 5, past: 3, ahead: [2, 9, 16, 23] });
      await pause(tx, B2, f.id, plusDays(f.t, 5), plusDays(f.t, 12));
      const ahead = await currentOf(tx, f.studentId); // the lessons in 2 and 16 days
      const during = await currentOf(tx, f.studentId, plusDays(f.t, 6));
      const other = await enrolment(tx, { studentId: f.studentId, branchId: B2, start: plusDays(f.t, -60), end: plusDays(f.t, 8) });
      return { f, ahead, during, other, both: await currentOf(tx, f.studentId, plusDays(f.t, 6)) };
    });
    expect(r.ahead).toMatchObject({ id: r.f.id, ends: plusDays(r.f.t, 16) });
    expect(r.during).toEqual(NONE);
    expect(r.both).toMatchObject({ id: r.other, open: null });
  });

  it("a course open by its lessons is named before one ending sooner whose days window may still be closed", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await lessonsCourse(tx, { lessons: 5, past: 3, ahead: [10, 20] });
      await enrolment(tx, { studentId: f.studentId, branchId: B2, start: plusDays(f.t, -60), end: plusDays(f.t, 12) });
      const promo = await earlyPromotion(tx, 3);
      return { f, now: await currentOf(tx, f.studentId), quote: await quoted(tx, f.studentId, promo) };
    });
    expect(r.now.id).toBe(r.f.id);
    expect(r.quote.auto).toBe(true);
  });

  it("the renewal reminder's offer shows the early price from today, not from the promotion's days", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 3);
      const f = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [7, 14, 21] });
      await earlyPromotion(tx, 7);
      await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold) values (${A.id}, ${B2}, ${SESSIONS.id}, 3)
                           on conflict (tenant_id, course_id, branch_id) do update set sessions_left_threshold = 3, days_before_end = null`);
      const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
      await setRequestContext(tx, system);
      await tx.execute(sql`select * from app_renewal_sync(${f.t}::date)`);
      const asSystem = await readRenewalOfferInputs(tx, f.id);
      await setRequestContext(tx, staff("sales"));
      return { f, asSystem, asSales: await readRenewalOfferInputs(tx, f.id) };
    });
    expect(r.asSystem).toMatchObject({ conditionEnrolmentId: r.f.id, conditionEndsOn: plusDays(r.f.t, 21), conditionOpenFrom: r.f.t });
    expect(r.asSales).toEqual(r.asSystem);
    expect(renewalOffer(r.asSystem!, DEFAULT_VND_ROUNDING)).toMatchObject({ offerFrom: r.f.t, offerTo: plusDays(r.f.t, 21), opensLater: false });
  });
});

describe("setting, recorded prices, access and rollback (AC8-AC10)", () => {
  it("changing N or a pause touches no recorded price; only a price made afterwards follows it", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 3);
      const f = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [7, 14, 21] });
      const promo = await earlyPromotion(tx, 7);
      const first = await price(tx, f.studentId, B2, promo, f.id, plusDays(f.t, 21));
      const recorded = () =>
        rows(tx, sql`select p.revision, p.agreed_price_vnd::text as agreed, d.amount_vnd::text as amount, d.condition_enrolment_id as cond, d.pay_by::text as pay_by
                       from enrolment_price p join enrolment_discount d on d.enrolment_id = p.enrolment_id where p.enrolment_id = ${first.id}`);
      const before = await recorded();
      await setting(tx, N_KEY, 1);
      const later = await price(tx, f.studentId, B2, promo, f.id, plusDays(f.t, 21));
      await pause(tx, B2, f.id, plusDays(f.t, 1), plusDays(f.t, 8));
      return { first, later, before, after: await recorded() };
    });
    expect(r.first.refused).toBeNull();
    expect(r.before).toHaveLength(1);
    expect(r.after).toEqual(r.before);
    expect(r.later.refused).toBe("enrolment_discount_condition_not_met");
  });

  it("N is the center's own: another center's value changes nothing; the app role cannot call the readers; staff other than the owner cannot store N", async () => {
    const r = await inRollback(async (tx) => {
      const f = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [7] });
      const readers = [await constraintOf(tx, sql`select app_early_renewal_sessions_left()`), await constraintOf(tx, sql`select app_pause_extend_month_courses()`)];
      const stored: Record<string, string | null> = {};
      for (const role of ["branch_manager", "sales", "accountant", "hr", "teacher"] as const) {
        await setRequestContext(tx, staff(role));
        stored[role] = await constraintOf(tx, sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${N_KEY}, '3'::jsonb)`);
      }
      const ownerB = B.users.find((u) => u.role === "owner")!;
      await setRequestContext(tx, { tenantId: B.id, userId: ownerB.id, role: "owner", branchIds: B.branches.map((b) => b.id) });
      await setting(tx, N_KEY, 10, B.id);
      await setRequestContext(tx, staff("owner"));
      return { readers, stored, current: await currentOf(tx, f.studentId) };
    });
    expect(r.readers).toEqual(["42501", "42501"]);
    expect(r.stored).toEqual({ branch_manager: "42501", sales: "42501", accountant: "42501", hr: "42501", teacher: "42501" });
    expect(r.current).toEqual(NONE);
  });

  it("rolling back 0176 restores the original end and ignores N, re-applying it restores both; recorded lines stay; the chain", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 3);
      const m = await monthCourse(tx, 3);
      await pause(tx, B2, m.id, plusDays(m.t, -30), plusDays(m.t, -21));
      const l = await lessonsCourse(tx, { lessons: 6, past: 3, ahead: [7, 14, 21] });
      const promo = await earlyPromotion(tx, 7);
      const saved = await price(tx, l.studentId, B2, promo, l.id, plusDays(l.t, 21));
      const lines = () => rows(tx, sql`select condition_enrolment_id, amount_vnd::text as amount, pay_by::text as pay_by from enrolment_discount where enrolment_id = ${saved.id}`);
      const before = await lines();
      const read = async (s: string) => (await one<{ ends: string | null }>(tx, sql`select current_ends_on::text as ends from app_promotion_conditions(${s}::uuid)`)).ends;
      const both = async () => [await read(m.studentId), await read(l.studentId)];
      const grants = async () =>
        rows(
          tx,
          sql`select p.proname, has_function_privilege('iem_app', p.oid, 'execute') as app, coalesce(p.proacl::text, '') like '%{=X%' as public
                from pg_proc p where p.proname in ('app_promotion_conditions', 'app_promotion_conditions_core', 'app_renewal_offer_inputs') order by 1`,
        );
      const now = [await both(), await grants()];
      await tx.execute(sql.raw(ROLLBACK_0176));
      const old = [await both(), await grants()];
      const helpers = await rows(tx, sql`select proname from pg_proc where proname in ('app_early_renewal_sessions_left', 'app_pause_extend_month_courses')`);
      await tx.execute(sql.raw(REAPPLY_0176));
      return { m, l, now, old, helpers, back: [await both(), await grants()], before, after: await lines() };
    }, "owner");
    const grants = [
      { proname: "app_promotion_conditions", app: true, public: false },
      { proname: "app_promotion_conditions_core", app: false, public: false },
      { proname: "app_renewal_offer_inputs", app: true, public: false },
    ];
    expect(r.now).toEqual([[plusDays(r.m.ends, 10), plusDays(r.l.t, 21)], grants]);
    expect(r.old).toEqual([[r.m.ends, null], grants]);
    expect(r.helpers).toEqual([]);
    expect(r.back).toEqual(r.now);
    expect(r.before).toHaveLength(1);
    expect(r.after).toEqual(r.before);
    expect(ROLLBACK_0175).toBe(`${ROLLBACK_0176}\n${DOWN_0175}`);
    expect(REAPPLY_0175).toBe(`${UP_0175}\n${REAPPLY_0176}`);
  });
});
