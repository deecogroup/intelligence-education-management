// Early renewal through the whole day the last lesson is marked, and renewal tasks and reminders counted from
// the end after pauses (issue #653, migrations 0180 and 0190; defaults rows 137, 337, 342, 343). Rolled-back transactions
// on the seeded database as the APP role; the owner role where a day has to pass (marks are stamped by the
// database) or a migration is rolled back. Generated, fake data.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getPlannedEnd } from "@/features/pauses/service";
import { quotePrice } from "@/features/pricing/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0179, REAPPLY_0179, ROLLBACK_0179, UP_0179 } from "./rollback-0179";
import { REAPPLY_0180, ROLLBACK_0180 } from "./rollback-0180";
import { DOWN_0188, REAPPLY_0188, ROLLBACK_0188, UP_0188 } from "./rollback-0188";
import { REAPPLY_0190, ROLLBACK_0190 } from "./rollback-0190";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Staff = RequestContext & { userId: string; role: StaffRole; branchIds: string[] };
const staff = (role: StaffRole, t: (typeof SEED_TENANTS)[number] = A): Staff => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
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
/** Runs `fn` as another actor, then back as the owner. */
async function asActor<T>(tx: Tx, c: RequestContext, fn: () => Promise<T>): Promise<T> {
  await setRequestContext(tx, c);
  const out = await fn();
  await setRequestContext(tx, staff("owner"));
  return out;
}

const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const todayOf = async (tx: Tx) => (await one<{ d: string }>(tx, sql`select app_tenant_today()::text as d`)).d;
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
async function student(tx: Tx): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${id}, ${A.id}, ${B2}, ${"LD-" + id.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  return id;
}
async function enrolment(tx: Tx, o: { studentId: string; courseId?: string; start: string; end?: string | null; lessons?: number }): Promise<string> {
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status)
        values (${A.id}, ${B2}, ${o.studentId}, ${o.courseId ?? SESSIONS.id}, ${o.start}, ${o.end ?? null},
                ${o.courseId === MONTHS.id ? null : (o.lessons ?? 24)}, 'active') returning id`,
  );
  return e.id;
}
const pause = async (tx: Tx, enrolmentId: string, from: string, to: string) =>
  (
    await one<{ id: string }>(
      tx,
      sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
          values (${A.id}, ${B2}, ${enrolmentId}, ${from}, ${to}, 'Việc gia đình (mẫu)') returning id`,
    )
  ).id;
async function earlyPromotion(tx: Tx, window = 7): Promise<string> {
  const p = await one<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
        values (${A.id}, 'Gia hạn sớm (mẫu)', 'early_renewal', ${window}, 'amount', 100000, '2026-01-01', true, 'active', true) returning id`,
  );
  await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`);
  return p.id;
}
type Current = { id: string | null; ends: string | null; open: string | null };
const currentOf = (tx: Tx, studentId: string, asOf: string | null = null) =>
  one<Current>(tx, sql`select current_enrolment_id as id, current_ends_on::text as ends, current_open_from::text as open from app_promotion_conditions(${studentId}::uuid, ${asOf}::date)`);
const NONE: Current = { id: null, ends: null, open: null };
async function ticked(tx: Tx, studentId: string, promotionId: string) {
  const r = await quotePrice({ tx }, staff("owner"), { studentId, courseId: SESSIONS.id });
  if (!r.ok) throw new Error(r.error.code);
  return r.data.autoSelectedIds.includes(promotionId);
}
/** A new enrolment priced with its early-renewal line; `refused` is the guard's constraint. */
async function price(tx: Tx, studentId: string, promotionId: string, cond: string, payBy: string) {
  const id = await enrolment(tx, { studentId, start: "2027-03-01" });
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${B2}, ${id}, 1, ${SESSIONS.feeVnd}, ${SESSIONS.feeVnd - 100_000})`);
  const refused = await constraintOf(
    tx,
    sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd, condition_enrolment_id, pay_by)
        values (${A.id}, ${B2}, ${id}, 1, ${promotionId}, 100000, ${cond}::uuid, ${payBy}::date)`,
  );
  return { id, refused };
}

/** A sessions enrolment with its own class: `days` are the lessons' days from today, none marked yet. */
async function lessonsCourse(tx: Tx, o: { lessons: number; days: number[]; end?: string }) {
  const t = await todayOf(tx);
  const start = plusDays(t, -40);
  const studentId = await student(tx);
  const id = await enrolment(tx, { studentId, start, lessons: o.lessons, end: o.end });
  const cls = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
        values (${A.id}, ${B2}, ${SESSIONS.id}, ${`LD-${randomUUID().slice(0, 8)}`}, 'Lớp mẫu', ${start}, 12, 'open') returning id`,
  );
  const place = await one<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B2}, ${cls.id}, ${id}, ${studentId}, ${start}) returning id`,
  );
  const lessons: string[] = [];
  for (const [i, d] of o.days.entries())
    lessons.push(
      (
        await one<{ id: string }>(
          tx,
          sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
              values (${A.id}, ${B2}, ${cls.id}, ${i + 1}, (${plusDays(t, d)}::date + time '00:01') at time zone 'Asia/Ho_Chi_Minh',
                      (${plusDays(t, d)}::date + time '01:00') at time zone 'Asia/Ho_Chi_Minh') returning id`,
        )
      ).id,
    );
  const mark = (i: number, status = "present") =>
    tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                   values (${A.id}, ${B2}, ${lessons[i]}, ${cls.id}, ${place.id}, ${studentId}, ${status})`);
  return { t, start, studentId, id, lessons, mark };
}
/** Owner role only: the mark of a lesson was recorded `daysAgo` days ago (attendance_guard stamps now()). */
async function markedAgo(tx: Tx, sessionId: string, daysAgo: number) {
  await tx.execute(sql`alter table attendance disable trigger attendance_guard`);
  await tx.execute(sql`update attendance set recorded_at = now() - ${daysAgo} * interval '1 day' where class_session_id = ${sessionId}`);
  await tx.execute(sql`alter table attendance enable trigger attendance_guard`);
}

/** The app's correction of a saved mark (attendance_guard stamps the moment). */
const correct = (tx: Tx, sessionId: string, status: string) => tx.execute(sql`update attendance set status = ${status} where class_session_id = ${sessionId}`);
/** Owner role only: the correction was made at `at`, an SQL timestamptz. */
async function correctedAt(tx: Tx, sessionId: string, at: Q) {
  await tx.execute(sql`alter table attendance disable trigger attendance_guard`);
  await tx.execute(sql`update attendance set counted_at = ${at} where class_session_id = ${sessionId}`);
  await tx.execute(sql`alter table attendance enable trigger attendance_guard`);
}
/** Local time `time` of the day `days` from today at the center. */
const localTime = (t: string, days: number, time: string) => sql`((${plusDays(t, days)}::date + ${time}::time) at time zone 'Asia/Ho_Chi_Minh')`;

/** A month course (3 months) ending `endIn` days from today before any pause (month ends may clamp it a little earlier). */
async function monthCourse(tx: Tx, endIn: number) {
  const t = await todayOf(tx);
  const d = await one<{ start: string; ends: string }>(
    tx,
    sql`select s::text as start, ((s + interval '3 months')::date - 1)::text as ends from (select (${plusDays(t, endIn + 1)}::date - interval '3 months')::date as s) x`,
  );
  const studentId = await student(tx);
  const id = await enrolment(tx, { studentId, courseId: MONTHS.id, start: d.start });
  return { t, studentId, id, ...d };
}
const rule = (tx: Tx, courseId: string, r: { days?: number; left?: number }) =>
  tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, days_before_end, sessions_left_threshold)
                 values (${A.id}, ${B2}, ${courseId}, ${r.days ?? null}, ${r.left ?? null})
                 on conflict (tenant_id, course_id, branch_id) do update
                   set days_before_end = excluded.days_before_end, sessions_left_threshold = excluded.sessions_left_threshold`);
const sync = (tx: Tx, asOf: string) => asActor(tx, SYSTEM, () => tx.execute(sql`select * from app_renewal_sync(${asOf}::date)`));
/** The enrolment's renewal and task as stored. */
const taskOf = (tx: Tx, id: string) =>
  rows<{ renewal: string; due_on: string; reason: string; task: string; task_due: string }>(
    tx,
    sql`select r.id as renewal, r.due_on::text, r.due_reason as reason, t.id as task, t.due_on::text as task_due
          from renewal r join follow_up_task t on t.renewal_id = r.id where r.enrolment_id = ${id}`,
  );
/** The reminder the job would file for the enrolment on that day, if any. */
const reminderOn = (tx: Tx, id: string, asOf: string) =>
  asActor(tx, SYSTEM, async () => (await rows<{ occasion: string }>(tx, sql`select occasion from app_renewal_reminders_due(${asOf}::date) where enrolment_id = ${id}`))[0]?.occasion ?? null);
const fileReminder = (tx: Tx, f: { id: string; studentId: string }, occasion: string) =>
  asActor(tx, SYSTEM, () =>
    tx.execute(sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, occasion)
                   values (${A.id}, ${B2}, 'renewal_reminder', 'student', ${f.studentId}, 'enrolment', ${f.id}, ${occasion})`),
  );
const endOf = async (tx: Tx, id: string) => (await one<{ d: string | null }>(tx, sql`select ends_on::text as d from app_renewal_end_dates(array[${id}]::uuid[])`)).d;

describe("courses sold by sessions: open through the day the last lesson is marked (AC1, AC2, AC4)", () => {
  it("D before the mark, D after it, D + 1: applies, applies with D as pay-by day, over", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const promo = await earlyPromotion(tx);
      const f = await lessonsCourse(tx, { lessons: 3, days: [-14, -7, 0] });
      await f.mark(0);
      await f.mark(1);
      const before = await currentOf(tx, f.studentId);
      await f.mark(2);
      return {
        f,
        before,
        day: await currentOf(tx, f.studentId),
        auto: await ticked(tx, f.studentId, promo),
        wrongDay: (await price(tx, f.studentId, promo, f.id, plusDays(f.t, 1))).refused,
        saved: (await price(tx, f.studentId, promo, f.id, f.t)).refused,
        next: await currentOf(tx, f.studentId, plusDays(f.t, 1)),
      };
    });
    const open = { id: r.f.id, ends: r.f.t, open: r.f.t };
    expect(r).toMatchObject({ before: open, day: open, auto: true, wrongDay: "enrolment_discount_condition_not_met", saved: null, next: NONE });
  });

  it("the day after (real clock): not ticked, refused by the guard; the price recorded on day D keeps its line (AC10)", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const promo = await earlyPromotion(tx);
      const f = await lessonsCourse(tx, { lessons: 2, days: [-14, -1] });
      await f.mark(0);
      await f.mark(1);
      const first = await price(tx, f.studentId, promo, f.id, f.t);
      const lines = () => rows(tx, sql`select p.agreed_price_vnd::text as agreed, d.amount_vnd::text as amount, d.pay_by::text as pay_by
                                         from enrolment_price p join enrolment_discount d on d.enrolment_id = p.enrolment_id where p.enrolment_id = ${first.id}`);
      const before = await lines();
      await markedAgo(tx, f.lessons[0], 14);
      await markedAgo(tx, f.lessons[1], 1);
      const second = await price(tx, f.studentId, promo, f.id, plusDays(f.t, -1));
      return { first: first.refused, before, now: await currentOf(tx, f.studentId), auto: await ticked(tx, f.studentId, promo), second: second.refused, after: await lines() };
    }, "owner");
    expect(r.first).toBeNull();
    expect(r.before).toHaveLength(1);
    expect(r).toMatchObject({ now: NONE, auto: false, second: "enrolment_discount_condition_not_met", after: r.before });
  });

  it("the day is the one the last lesson bought was marked: marked late counts from the marking, a mark beyond the lessons bought does not reopen it", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const late = await lessonsCourse(tx, { lessons: 2, days: [-14, -5] });
      await late.mark(1);
      await late.mark(0); // the older lesson is marked last, today
      await markedAgo(tx, late.lessons[1], 5);
      const extra = await lessonsCourse(tx, { lessons: 2, days: [-14, -7, 0] });
      for (const i of [0, 1, 2]) await extra.mark(i);
      await markedAgo(tx, extra.lessons[0], 14);
      await markedAgo(tx, extra.lessons[1], 7);
      return { late, lateNow: await currentOf(tx, late.studentId), extraNow: await currentOf(tx, extra.studentId) };
    }, "owner");
    expect(r.lateNow).toEqual({ id: r.late.id, ends: r.late.t, open: r.late.t });
    expect(r.extraNow).toEqual(NONE);
  });

  it("the last lesson used up by a make-up credit that expires: open through that day", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await lessonsCourse(tx, { lessons: 2, days: [-14, -7] });
      await f.mark(0);
      await f.mark(1, "excused");
      await markedAgo(tx, f.lessons[0], 14);
      await markedAgo(tx, f.lessons[1], 7);
      const [credit] = await rows<{ credit_id: string }>(tx, sql`select * from app_makeup_credit_sync_marks(${f.lessons[1]}::uuid, array[${f.studentId}]::uuid[])`);
      await tx.execute(sql`update makeup_credit set expires_at = now() - interval '1 minute' where id = ${credit.credit_id}`);
      const expired = await asActor(tx, SYSTEM, () => constraintOf(tx, sql`update makeup_credit set status = 'expired' where id = ${credit.credit_id}`));
      return { f, expired, now: await currentOf(tx, f.studentId), next: await currentOf(tx, f.studentId, plusDays(f.t, 1)) };
    }, "owner");
    expect(r.expired).toBeNull();
    expect(r.now).toEqual({ id: r.f.id, ends: r.f.t, open: r.f.t });
    expect(r.next).toEqual(NONE);
  });

  it("a stored end date: a later one no longer keeps a finished course open, an earlier one stays the last day; N not set: the stored date alone, as before", async () => {
    const r = await inRollback(async (tx) => {
      const t = await todayOf(tx);
      const later = await lessonsCourse(tx, { lessons: 1, days: [0], end: plusDays(t, 5) });
      const earlier = await lessonsCourse(tx, { lessons: 1, days: [-3], end: plusDays(t, -1) });
      const undated = await lessonsCourse(tx, { lessons: 1, days: [0] });
      for (const f of [later, earlier, undated]) await f.mark(0);
      const unset = [await currentOf(tx, later.studentId), await currentOf(tx, undated.studentId)];
      await setting(tx, N_KEY, 1);
      return { t, later, unset, now: await currentOf(tx, later.studentId), next: await currentOf(tx, later.studentId, plusDays(t, 1)), earlier: await currentOf(tx, earlier.studentId) };
    });
    expect(r.unset).toEqual([{ id: r.later.id, ends: plusDays(r.t, 5), open: null }, NONE]);
    expect(r.now).toEqual({ id: r.later.id, ends: r.t, open: r.t });
    expect(r.next).toEqual(NONE);
    expect(r.earlier).toEqual(NONE);
  });

  it("paused on day D: none (AC9); a month course: its last day applies, the next does not (AC3)", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await lessonsCourse(tx, { lessons: 1, days: [-1] });
      await f.mark(0);
      await pause(tx, f.id, f.t, plusDays(f.t, 3));
      const m = await monthCourse(tx, 10);
      const at = (n: number) => currentOf(tx, m.studentId, plusDays(m.ends, n));
      return { m, paused: await currentOf(tx, f.studentId), month: [await at(-1), await at(0), await at(1)] };
    });
    expect(r.paused).toEqual(NONE);
    const open = { id: r.m.id, ends: r.m.ends, open: null };
    expect(r.month).toEqual([open, open, NONE]);
  });
});

describe("an excused last lesson corrected later counts from the day of the correction (0190, row 337)", () => {
  /** Two lessons, the first present 14 days ago, the last saved as `last` 5 days ago. */
  async function twoLessons(tx: Tx, last: string) {
    const f = await lessonsCourse(tx, { lessons: 2, days: [-14, -5] });
    await f.mark(0);
    await f.mark(1, last);
    await markedAgo(tx, f.lessons[0], 14);
    await markedAgo(tx, f.lessons[1], 5);
    return f;
  }
  const around = async (tx: Tx, f: { t: string; studentId: string }) => {
    const out: Current[] = [];
    for (const n of [-1, 0, 1]) out.push(await currentOf(tx, f.studentId, plusDays(f.t, n)));
    return out;
  };

  it.each(["present", "late", "absent"])("excused, corrected to %s on day D: open on D - 1 and D with D as pay-by day, over on D + 1", async (status) => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const promo = await earlyPromotion(tx);
      const f = await twoLessons(tx, "excused");
      const before = await currentOf(tx, f.studentId);
      await correct(tx, f.lessons[1], status);
      return {
        f,
        before,
        days: await around(tx, f),
        auto: await ticked(tx, f.studentId, promo),
        oldDay: (await price(tx, f.studentId, promo, f.id, plusDays(f.t, -5))).refused,
        saved: (await price(tx, f.studentId, promo, f.id, f.t)).refused,
      };
    }, "owner");
    const on = (d: string) => ({ id: r.f.id, ends: r.f.t, open: d });
    // Before the correction one lesson is left, none planned: its last day is the day asked about (0176).
    expect(r.before).toEqual(on(r.f.t));
    expect(r.days).toEqual([on(plusDays(r.f.t, -1)), on(r.f.t), NONE]);
    expect(r).toMatchObject({ auto: true, oldDay: "enrolment_discount_condition_not_met", saved: null });
  });

  it("not corrected from excused: a change between present, late and absent, or a note, keeps the day of the first marking", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await twoLessons(tx, "present");
      const seen = [await around(tx, f)];
      for (const status of ["late", "absent", "present"]) {
        await correct(tx, f.lessons[1], status);
        seen.push(await around(tx, f));
      }
      await tx.execute(sql`update attendance set note = 'Ghi chú mẫu' where class_session_id = ${f.lessons[1]}`);
      seen.push(await around(tx, f));
      return { f, seen, marked: await currentOf(tx, f.studentId, plusDays(f.t, -5)) };
    }, "owner");
    expect(r.seen).toEqual(Array(5).fill([NONE, NONE, NONE]));
    expect(r.marked).toEqual({ id: r.f.id, ends: plusDays(r.f.t, -5), open: plusDays(r.f.t, -5) });
  });

  it("an earlier lesson corrected last uses up the course that day; excused again and corrected again counts from the last correction", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await lessonsCourse(tx, { lessons: 2, days: [-14, -5] });
      await f.mark(0, "excused");
      await f.mark(1);
      await markedAgo(tx, f.lessons[0], 14);
      await markedAgo(tx, f.lessons[1], 5);
      await correct(tx, f.lessons[0], "present");
      const first = await around(tx, f);
      await correctedAt(tx, f.lessons[0], sql`now() - interval '3 days'`);
      const later = await around(tx, f);
      await correct(tx, f.lessons[0], "late"); // not a new use: stays 3 days ago
      const same = await around(tx, f);
      await correct(tx, f.lessons[0], "excused");
      await correct(tx, f.lessons[0], "present");
      return { f, first, later, same, again: await around(tx, f) };
    }, "owner");
    const open = [plusDays(r.f.t, -1), r.f.t].map((d) => ({ id: r.f.id, ends: r.f.t, open: d }));
    expect(r.first).toEqual([...open, NONE]);
    expect(r.later).toEqual([NONE, NONE, NONE]);
    expect(r.same).toEqual([NONE, NONE, NONE]);
    expect(r.again).toEqual([...open, NONE]);
  });

  it("the day is the center's, not the UTC one: 00:05 counts as that day, 23:55 as the day before", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const f = await twoLessons(tx, "excused");
      await correct(tx, f.lessons[1], "present");
      await correctedAt(tx, f.lessons[1], localTime(f.t, 0, "00:05")); // 17:05 UTC the day before
      const early = await around(tx, f);
      await correctedAt(tx, f.lessons[1], localTime(f.t, -1, "23:55"));
      return { f, early, late: await around(tx, f) };
    }, "owner");
    const yesterday = plusDays(r.f.t, -1);
    expect(r.early).toEqual([{ id: r.f.id, ends: r.f.t, open: yesterday }, { id: r.f.id, ends: r.f.t, open: r.f.t }, NONE]);
    expect(r.late).toEqual([{ id: r.f.id, ends: yesterday, open: yesterday }, NONE, NONE]);
  });

  it("the app cannot choose the moment: no update right, and an insert is cleared", async () => {
    const r = await inRollback(async (tx) => {
      const f = await lessonsCourse(tx, { lessons: 2, days: [-14, -5] });
      await f.mark(0, "excused");
      const at = async (i: number) => (await one<{ set: boolean }>(tx, sql`select counted_at is not null as set from attendance where class_session_id = ${f.lessons[i]}`)).set;
      const update = await constraintOf(tx, sql`update attendance set counted_at = now() where class_session_id = ${f.lessons[0]}`);
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, counted_at)
                           select a.tenant_id, a.branch_id, ${f.lessons[1]}::uuid, a.class_id, a.class_enrolment_id, a.student_id, 'present', now() - interval '9 days'
                             from attendance a where a.class_session_id = ${f.lessons[0]}`);
      const inserted = await at(1);
      await correct(tx, f.lessons[0], "present");
      return { update, inserted, corrected: await at(0) };
    });
    expect(r).toEqual({ update: "42501", inserted: false, corrected: true });
  });

  it("rolling back 0190 counts from the first marking again, re-applying it stamps new corrections; recorded prices stay; the chain", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      const promo = await earlyPromotion(tx);
      const f = await twoLessons(tx, "excused");
      await correct(tx, f.lessons[1], "present");
      const saved = await price(tx, f.studentId, promo, f.id, f.t);
      const defs = () =>
        rows(tx, sql`select proname, md5(pg_get_functiondef(oid)) as h, proacl::text as acl from pg_proc
                      where pronamespace = 'public'::regnamespace and proname in ('app_promotion_conditions_core', 'attendance_guard') order by 1`);
      const lines = () => rows(tx, sql`select amount_vnd::text as amount, pay_by::text as pay_by from enrolment_discount where enrolment_id = ${saved.id}`);
      const now = { defs: await defs(), lines: await lines(), open: await currentOf(tx, f.studentId) };
      await tx.execute(sql.raw(ROLLBACK_0190));
      const old = { defs: await defs(), lines: await lines(), open: await currentOf(tx, f.studentId) };
      const column = await rows(tx, sql`select 1 from pg_attribute where attrelid = 'attendance'::regclass and attname = 'counted_at' and not attisdropped`);
      await tx.execute(sql.raw(REAPPLY_0190));
      await correct(tx, f.lessons[1], "excused");
      await correct(tx, f.lessons[1], "present");
      return { f, saved: saved.refused, now, old, column, back: { defs: await defs(), lines: await lines(), open: await currentOf(tx, f.studentId) } };
    }, "owner");
    expect(r.saved).toBeNull();
    expect(r.now.open).toEqual({ id: r.f.id, ends: r.f.t, open: r.f.t });
    expect(r.now.lines).toHaveLength(1);
    expect(r.old.open).toEqual(NONE);
    expect(r.old.lines).toEqual(r.now.lines);
    expect(r.column).toEqual([]);
    expect(r.back).toEqual(r.now);
    expect(ROLLBACK_0188).toBe(`${ROLLBACK_0190}\n${DOWN_0188}`);
    expect(REAPPLY_0188).toBe(`${UP_0188}\n${REAPPLY_0190}`);
  });
});

describe("renewal tasks and reminders count from the end after pauses (AC5-AC9)", () => {
  it("the task opens by the extended end; without a pause or with the setting off by the original one", async () => {
    const r = await inRollback(async (tx) => {
      await rule(tx, MONTHS.id, { days: 20 });
      const plain = await monthCourse(tx, 40);
      const paused = await monthCourse(tx, 40);
      await pause(tx, paused.id, plusDays(paused.t, -10), plusDays(paused.t, -1)); // 10 days
      const at = async (day: string) => {
        await sync(tx, day);
        return [(await taskOf(tx, plain.id)).length, (await taskOf(tx, paused.id)).length];
      };
      const e = plain.ends;
      const opened = [await at(plusDays(e, -21)), await at(plusDays(e, -20)), await at(plusDays(e, -11)), await at(plusDays(e, -10))];
      await setting(tx, EXTEND_KEY, false);
      const off = await monthCourse(tx, 40);
      await pause(tx, off.id, plusDays(off.t, -10), plusDays(off.t, -1));
      await sync(tx, plusDays(e, -20));
      return { opened, reason: (await taskOf(tx, paused.id))[0].reason, off: (await taskOf(tx, off.id)).length };
    });
    expect(r).toEqual({ opened: [[0, 0], [1, 0], [1, 0], [1, 1]], reason: "days_before_end", off: 1 });
  });

  it("reminders go 14, 7 and 3 days before the extended end, the offer's last day, and not before the original one", async () => {
    const r = await inRollback(async (tx) => {
      await rule(tx, MONTHS.id, { days: 60 });
      const f = await monthCourse(tx, 40);
      await sync(tx, f.t);
      const days = async (end: string) => {
        const out: (string | null)[] = [];
        for (const n of [14, 7, 3, 0]) out.push(await reminderOn(tx, f.id, plusDays(end, -n)));
        return out;
      };
      const none = await days(f.ends);
      const before = await taskOf(tx, f.id);
      await pause(tx, f.id, plusDays(f.t, -40), plusDays(f.t, -11)); // 30 days
      const extended = plusDays(f.ends, 30);
      await sync(tx, f.t);
      const result = {
        none,
        original: await days(f.ends),
        moved: await days(extended),
        sameTask: JSON.stringify(await taskOf(tx, f.id)) === JSON.stringify(before),
        one: [await endOf(tx, f.id), (await getPlannedEnd(tx, f.id))!.plannedEnd, (await currentOf(tx, f.studentId)).ends].map((d) => d === extended),
      };
      await setting(tx, EXTEND_KEY, false);
      return { ...result, off: await days(f.ends) };
    });
    const all = ["d14", "d7", "d3", null];
    expect(r).toEqual({ none: all, original: [null, null, null, null], moved: all, sameTask: true, one: [true, true, true], off: all });
  });

  it("a reminder already filed is not repeated after a pause; the ones not yet filed follow the new end; none while paused", async () => {
    const r = await inRollback(async (tx) => {
      await rule(tx, MONTHS.id, { days: 60 });
      const f = await monthCourse(tx, 14);
      await sync(tx, f.t);
      await fileReminder(tx, f, "d14");
      await pause(tx, f.id, plusDays(f.t, 1), plusDays(f.t, 20)); // 20 days ahead
      const end = plusDays(f.ends, 20);
      return {
        during: await reminderOn(tx, f.id, plusDays(f.ends, -3)),
        d14: await reminderOn(tx, f.id, plusDays(end, -13)),
        d7: await reminderOn(tx, f.id, plusDays(end, -7)),
        d3: await reminderOn(tx, f.id, plusDays(end, -3)),
      };
    });
    expect(r).toEqual({ during: null, d14: null, d7: "d7", d3: "d3" });
  });

  it("a course sold by sessions: the estimated last day skips the lessons inside a pause, like the offer", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      await rule(tx, SESSIONS.id, { left: 2 });
      const f = await lessonsCourse(tx, { lessons: 2, days: [2, 9, 16, 23] });
      await sync(tx, f.t);
      const before = [await reminderOn(tx, f.id, plusDays(f.t, 6)), (await currentOf(tx, f.studentId)).ends];
      await pause(tx, f.id, plusDays(f.t, 5), plusDays(f.t, 12));
      return { f, before, original: await reminderOn(tx, f.id, plusDays(f.t, 4)), moved: await reminderOn(tx, f.id, plusDays(f.t, 13)), ends: (await currentOf(tx, f.studentId)).ends };
    });
    expect(r.before).toEqual(["d3", plusDays(r.f.t, 9)]);
    // 12 days before the new last day: its 14-day reminder (two days late), not a 7- or 3-day one of the old day.
    expect(r).toMatchObject({ original: "d14", moved: "d3", ends: plusDays(r.f.t, 16) });
  });
});

describe("app_renewal_end_dates: access, and the rollback", () => {
  it("office roles and the system; HR, teachers and signed-out visitors are refused; another branch or center sees nothing", async () => {
    const r = await inRollback(async (tx) => {
      const f = await monthCourse(tx, 10);
      await pause(tx, f.id, plusDays(f.t, -5), plusDays(f.t, -1));
      const q = sql`select ends_on::text as d from app_renewal_end_dates(array[${f.id}]::uuid[])`;
      const read = (c: RequestContext) => asActor(tx, c, async () => (await rows<{ d: string }>(tx, q)).map((x) => x.d));
      const refused = (c: RequestContext) => asActor(tx, c, () => constraintOf(tx, q));
      return {
        end: plusDays(f.ends, 5),
        sales: await read({ ...staff("sales"), branchIds: [B2] }),
        accountant: await read({ ...staff("accountant"), branchIds: [B2] }),
        system: await read(SYSTEM),
        otherBranch: await read({ ...staff("branch_manager"), branchIds: [B1] }),
        otherCenter: await read(staff("owner", B)),
        hr: await refused(staff("hr")),
        teacher: await refused(staff("teacher")),
        anonymous: await refused({ actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] }),
      };
    });
    const no = "renewal_end_dates_role";
    expect(r).toEqual({ end: r.end, sales: [r.end], accountant: [r.end], system: [r.end], otherBranch: [], otherCenter: [], hr: no, teacher: no, anonymous: no });
  });

  it("rolling back 0180 restores the earlier rules, re-applying it restores the new ones; stored data and grants stay; the chain", async () => {
    const r = await inRollback(async (tx) => {
      await setting(tx, N_KEY, 2);
      await rule(tx, MONTHS.id, { days: 60 });
      const promo = await earlyPromotion(tx);
      const l = await lessonsCourse(tx, { lessons: 1, days: [0] });
      await l.mark(0);
      const saved = await price(tx, l.studentId, promo, l.id, l.t);
      const m = await monthCourse(tx, 40);
      await pause(tx, m.id, plusDays(m.t, -10), plusDays(m.t, -1));
      await sync(tx, m.t);
      const state = async () => ({
        last: (await currentOf(tx, l.studentId)).id === l.id,
        original: await reminderOn(tx, m.id, plusDays(m.ends, -7)),
        extended: await reminderOn(tx, m.id, plusDays(m.ends, 3)),
      });
      const stored = async () => [
        await rows(tx, sql`select amount_vnd::text as amount, pay_by::text as pay_by from enrolment_discount where enrolment_id = ${saved.id}`),
        await taskOf(tx, m.id),
        await rows(
          tx,
          sql`select p.proname, has_function_privilege('iem_app', p.oid, 'execute') as app, coalesce(p.proacl::text, '') like '%{=X%' as public
                from pg_proc p where p.proname in ('app_promotion_conditions_core', 'app_renewal_sync', 'app_renewal_reminder_ends_on') order by 1`,
        ),
      ];
      const now = await state();
      const before = await stored();
      await tx.execute(sql.raw(ROLLBACK_0180));
      const old = await state();
      const during = await stored();
      const helper = await rows(tx, sql`select 1 from pg_proc where proname = 'app_renewal_end_dates'`);
      await tx.execute(sql.raw(REAPPLY_0180));
      return { now, old, helper, back: await state(), before, during, after: await stored() };
    }, "owner");
    expect(r.now).toEqual({ last: true, original: null, extended: "d7" });
    expect(r.old).toEqual({ last: false, original: "d7", extended: null });
    expect(r.helper).toEqual([]);
    expect(r.back).toEqual(r.now);
    expect(r.before[2]).toEqual([
      { proname: "app_promotion_conditions_core", app: false, public: false },
      { proname: "app_renewal_reminder_ends_on", app: false, public: false },
      { proname: "app_renewal_sync", app: true, public: false },
    ]);
    expect(r.during).toEqual(r.before);
    expect(r.after).toEqual(r.before);
    expect(ROLLBACK_0179).toBe(`${ROLLBACK_0180}\n${DOWN_0179}`);
    expect(REAPPLY_0179).toBe(`${UP_0179}\n${REAPPLY_0180}`);
  });
});
