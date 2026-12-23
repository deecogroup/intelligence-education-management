// Pause flow services (issue #123): pauseEnrolment, changePauseEnd, cancelPause, endPauseToday,
// listEnrolmentPauses, listPauseReturns, getPlannedEnd and getPauseScreen against the seeded database
// as the APP role. Every test runs in a transaction that is rolled back. The database rules
// themselves (guard, rosters, roles) are in pause-effects.test.ts; here: the order of checks (403
// before the lookup, 404 for other branches), that the permission map agrees with the row policies,
// every mapped error, the frozen sessions, the audit entries, versions, the month-course end date
// with the setting on and off, and the returns list.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { sessionsInRange } from "@/features/absences/service";
import { cancelPause, changePauseEnd, endPauseToday, getPauseScreen, getPlannedEnd, listEnrolmentPauses, listPauseReturns, pauseEnrolment } from "@/features/pauses/service";
import { addDays } from "@/features/classes/plan";
import { todayIn } from "@/lib/format/date";
import { can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { readPausePeriods } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { endEnrolment } from "./end-enrolment";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): Ctx => ({ tenantId: A.id, userId: user(role).id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds });
const sc = A.records.schedule;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, by sessions, sessions to 2027-01-25
const P1 = sc.classEnrolments.find((ce) => ce.classId === C1.id && ce.leftOn === null)!;
const C4 = sc.classes.find((c) => c.code === "TN1-B")!; // branch 2
const P4 = sc.classEnrolments.find((ce) => ce.classId === C4.id && ce.leftOn === null)!;
const MONTHS = A.records.courses.find((c) => c.billingUnit === "months")!; // branch 2
const E_MONTHS = A.records.enrolments.find((e) => e.courseId === MONTHS.id)!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
/** The day `n` days from today: pauses that change an end date are checked against the real clock (pause.past_end). */
const d = (n: number) => addDays(TODAY, n);
const MISSING = "00000000-0000-4000-8000-0000000000ff";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
/** Settings are the owner's to write: switch to the owner for the insert, then back to `back`. */
async function setSetting(tx: Tx, back: Ctx, key: string, value: unknown) {
  await as(tx, ctx("owner"));
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
  await as(tx, back);
}

const pause = (tx: Tx, c: Ctx, raw: Record<string, unknown>) => pauseEnrolment({ tx }, c, raw);
const body = (enrolmentId: string, over: Record<string, unknown> = {}) => ({ enrolmentId, startsOn: "2027-01-04", endsOn: "2027-01-10", reason: "Gia đình đi xa (mẫu)", ...over });
async function made(tx: Tx, c: Ctx, over: Record<string, unknown> = {}, enrolmentId = P1.enrolmentId) {
  const r = await pause(tx, c, body(enrolmentId, over));
  if (!r.ok) throw new Error(`pause failed: ${JSON.stringify(r)}`);
  return r.data;
}
const sessionOn = async (tx: Tx, classId: string, from: string, to: string) =>
  (
    await rows<{ id: string; day: string }>(
      tx,
      sql`select s.id, (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day from class_session s
           where s.class_id = ${classId} and s.status <> 'cancelled'
             and (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date between ${from}::date and ${to}::date order by s.starts_at`,
    )
  )[0];

describe("who may pause (AC5): the map and the database agree", () => {
  const roles: StaffRole[] = ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"];
  it.each(roles)("%s: the map's write right is the database's", async (role) => {
    const c = ctx(role);
    const mayWrite = can(c, "write", "pauses", B1);
    const r = await inRollback(c, async (tx) => {
      const e = await refused(() => pause(tx, c, body(P1.enrolmentId)));
      return e;
    });
    if (mayWrite) expect(r).toBeNull();
    else expect(r).toBeInstanceOf(ForbiddenError);
  });

  it("sales, HR, teachers and the accountant are refused before anything is looked up", async () => {
    for (const role of ["sales", "hr", "teacher", "accountant"] as const) {
      const c = ctx(role);
      const e = await inRollback(c, (tx) => refused(() => pause(tx, c, body(MISSING))));
      expect(e, role).toBeInstanceOf(ForbiddenError);
    }
  });

  it("reads: the accountant may list pauses, sales, HR and teachers get 403", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      await made(tx, ctx("branch_manager"));
      await as(tx, ctx("accountant"));
      const r = await listEnrolmentPauses({ tx }, ctx("accountant"), P1.enrolmentId);
      expect(r.ok && r.data.pauses).toHaveLength(1);
      for (const role of ["sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        expect(await refused(() => listEnrolmentPauses({ tx }, ctx(role), P1.enrolmentId)), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => listPauseReturns({ tx }, ctx(role), {})), role).toBeInstanceOf(ForbiddenError);
      }
    });
  });

  it("an enrolment of another branch or an unknown one is not_found for a branch manager", async () => {
    const c = ctx("branch_manager");
    await inRollback(c, async (tx) => {
      expect(await pause(tx, c, body(P4.enrolmentId))).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await pause(tx, c, body(MISSING))).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await listEnrolmentPauses({ tx }, c, P4.enrolmentId)).toEqual({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("pauseEnrolment (AC1, AC2, AC4)", () => {
  it("records the pause, the sessions left as frozen, and an audit entry without the reason", async () => {
    const c = ctx("branch_manager");
    const r = await inRollback(c, async (tx) => {
      const done = await made(tx, c);
      const [row] = await rows<{ starts_on: string; ends_on: string; reason: string; sessions_frozen: number | null; status: string; created_by: string }>(
        tx,
        sql`select starts_on::text, ends_on::text, reason, sessions_frozen, status, created_by from pause where id = ${done.pauseId}`,
      );
      const audit = await rows<{ entity_type: string; branch_id: string; data: Record<string, unknown> }>(tx, sql`select entity_type, branch_id, data from audit_log where action = 'enrolment.paused' and entity_id = ${done.pauseId}`);
      const place = await rows<{ left_on: string | null }>(tx, sql`select left_on::text from class_enrolment where id = ${P1.id}`);
      return { done, row, audit, place };
    });
    expect(r.done).toMatchObject({ days: 7 });
    expect(r.done.sessionsFrozen).toBeGreaterThan(0);
    expect(r.row).toMatchObject({ starts_on: "2027-01-04", ends_on: "2027-01-10", reason: "Gia đình đi xa (mẫu)", sessions_frozen: r.done.sessionsFrozen, status: "active", created_by: user("branch_manager").id });
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({ entity_type: "pause", branch_id: B1 });
    expect(r.audit[0].data).toMatchObject({ enrolmentId: P1.enrolmentId, startsOn: "2027-01-04", endsOn: "2027-01-10", days: 7 });
    expect(JSON.stringify(r.audit[0].data)).not.toContain("Gia đình");
    expect(r.place[0].left_on).toBeNull(); // the class place is untouched: the seat is held
  });

  it("the student leaves the session roster for the paused days and returns after", async () => {
    const c = ctx("branch_manager");
    const r = await inRollback(c, async (tx) => {
      const inside = await sessionOn(tx, C1.id, "2027-01-04", "2027-01-10");
      const after = await sessionOn(tx, C1.id, "2027-01-11", "2027-01-20");
      await made(tx, c);
      const on = async (id: string) => (await rows<{ student_id: string }>(tx, sql`select student_id from app_session_roster(${id}::uuid)`)).some((x) => x.student_id === P1.studentId);
      return { inside: await on(inside.id), after: await on(after.id) };
    });
    expect(r).toEqual({ inside: false, after: true });
  });

  it("a course sold by months freezes no sessions", async () => {
    const c = ctx("owner");
    const r = await inRollback(c, async (tx) => {
      const done = await made(tx, c, { startsOn: E_MONTHS.startDate, endsOn: E_MONTHS.startDate }, E_MONTHS.id);
      return done;
    });
    expect(r.sessionsFrozen).toBeNull();
  });

  it("validation: both dates, the order, the reason, unknown keys", async () => {
    const c = ctx("branch_manager");
    await inRollback(c, async (tx) => {
      expect(await pause(tx, c, body(P1.enrolmentId, { endsOn: "2027-01-03" }))).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { endsOn: "pause.end_before_start" } } });
      expect(await pause(tx, c, body(P1.enrolmentId, { reason: "   " }))).toMatchObject({ ok: false, error: { fields: { reason: "pause.reason_required" } } });
      expect(await pause(tx, c, body(P1.enrolmentId, { reason: "a".repeat(501) }))).toMatchObject({ ok: false, error: { fields: { reason: "validation.too_long" } } });
      expect(await pause(tx, c, body(P1.enrolmentId, { startsOn: "2027-02-30" }))).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect((await pause(tx, c, { ...body(P1.enrolmentId), tenantId: A.id })).ok).toBe(false);
    });
  });

  it("AC4: a branch manager may pause up to the limit; longer needs the owner (setting pauses.max_days)", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(bm, async (tx) => {
      const sixty = await pause(tx, bm, body(P1.enrolmentId, { startsOn: "2027-01-04", endsOn: "2027-03-04" }));
      return { sixty };
    });
    expect(r.sixty).toMatchObject({ ok: true, data: { days: 60 } });
    const r2 = await inRollback(bm, async (tx) => pause(tx, bm, body(P1.enrolmentId, { startsOn: "2027-01-04", endsOn: "2027-03-05" })));
    expect(r2).toEqual({ ok: false, error: { code: "pause.owner_required", meta: { maxDays: 60 } } });
    const owner = ctx("owner");
    const r3 = await inRollback(owner, async (tx) => pause(tx, owner, body(P1.enrolmentId, { startsOn: "2027-01-04", endsOn: "2027-03-05" })));
    expect(r3).toMatchObject({ ok: true, data: { days: 61 } });
    const r4 = await inRollback(bm, async (tx) => {
      await setSetting(tx, bm, "pauses.max_days", 10);
      return pause(tx, bm, body(P1.enrolmentId, { startsOn: "2027-01-04", endsOn: "2027-01-14" }));
    });
    expect(r4).toEqual({ ok: false, error: { code: "pause.owner_required", meta: { maxDays: 10 } } });
  });

  it("overlap, outside the enrolment, not active, and attendance already taken", async () => {
    const c = ctx("owner");
    const r = await inRollback(c, async (tx) => {
      await made(tx, c);
      const overlap = await pause(tx, c, body(P1.enrolmentId, { startsOn: "2027-01-08", endsOn: "2027-01-12" }));
      const before = await pause(tx, c, body(P1.enrolmentId, { startsOn: "2000-01-01", endsOn: "2000-01-02" }));
      const [{ first }] = await rows<{ first: string }>(
        tx,
        sql`select min((s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as first
              from attendance a join class_session s on s.id = a.class_session_id where a.class_enrolment_id = ${P1.id}`,
      );
      const taken = first ? await pause(tx, c, body(P1.enrolmentId, { startsOn: first, endsOn: first })) : null;
      await tx.execute(endEnrolment(P4.enrolmentId, "finished"));
      const inactive = await pause(tx, c, body(P4.enrolmentId, { startsOn: "2027-01-04", endsOn: "2027-01-05" }));
      return { overlap, before, taken, first, inactive };
    });
    expect(r.overlap).toEqual({ ok: false, error: { code: "pause.overlap" } });
    expect(r.before).toEqual({ ok: false, error: { code: "pause.outside_enrolment" } });
    expect(r.inactive).toEqual({ ok: false, error: { code: "pause.not_active" } });
    if (r.first) expect(r.taken).toEqual({ ok: false, error: { code: "pause.attendance_taken", meta: { firstDay: r.first } } });
  });
});

describe("changing, ending and cancelling a pause", () => {
  it("changePauseEnd: longer and shorter, the version moves, an audit entry each time", async () => {
    const c = ctx("branch_manager");
    const r = await inRollback(c, async (tx) => {
      const done = await made(tx, c, { startsOn: d(3), endsOn: d(9) });
      const longer = await changePauseEnd({ tx }, c, { pauseId: done.pauseId, endsOn: d(13), version: done.version });
      const stale = await changePauseEnd({ tx }, c, { pauseId: done.pauseId, endsOn: d(11), version: done.version });
      const same = longer.ok ? await changePauseEnd({ tx }, c, { pauseId: done.pauseId, endsOn: d(13), version: longer.data.version }) : null;
      const before = longer.ok ? await changePauseEnd({ tx }, c, { pauseId: done.pauseId, endsOn: d(2), version: longer.data.version }) : null;
      const shorter = longer.ok ? await changePauseEnd({ tx }, c, { pauseId: done.pauseId, endsOn: d(5), version: longer.data.version }) : null;
      const [row] = await rows<{ ends_on: string; version: number }>(tx, sql`select ends_on::text, version from pause where id = ${done.pauseId}`);
      const audit = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.pause_changed' and entity_id = ${done.pauseId} order by occurred_at`);
      return { done, longer, stale, same, before, shorter, row, audit };
    });
    expect(r.longer).toMatchObject({ ok: true, data: { cancelled: false, version: r.done.version + 1 } });
    expect(r.stale).toEqual({ ok: false, error: { code: "conflict.stale" } });
    expect(r.same).toEqual({ ok: false, error: { code: "pause.nothing_to_change" } });
    expect(r.before).toMatchObject({ ok: false, error: { fields: { endsOn: "pause.end_before_start" } } });
    expect(r.shorter).toMatchObject({ ok: true });
    expect(r.row.ends_on).toBe(d(5));
    expect(r.audit.map((a) => a.data)).toEqual([
      { enrolmentId: P1.enrolmentId, endsOn: d(13), cancelled: false },
      { enrolmentId: P1.enrolmentId, endsOn: d(5), cancelled: false },
    ]);
  });

  it("a branch manager may shorten a pause the owner made longer than the limit, but not lengthen it", async () => {
    const owner = ctx("owner");
    const bm = ctx("branch_manager");
    const r = await inRollback(owner, async (tx) => {
      const done = await made(tx, owner, { startsOn: d(3), endsOn: d(87) });
      await as(tx, bm);
      const longer = await changePauseEnd({ tx }, bm, { pauseId: done.pauseId, endsOn: d(117), version: done.version });
      const shorter = await changePauseEnd({ tx }, bm, { pauseId: done.pauseId, endsOn: d(40), version: done.version });
      return { longer, shorter };
    });
    expect(r.longer).toMatchObject({ ok: false, error: { code: "pause.owner_required" } });
    expect(r.shorter).toMatchObject({ ok: true });
  });

  it("cancelPause: the student is expected again at once; a cancelled pause stays cancelled", async () => {
    const c = ctx("branch_manager");
    const r = await inRollback(c, async (tx) => {
      const inside = await sessionOn(tx, C1.id, "2027-01-04", "2027-01-10");
      const done = await made(tx, c);
      const on = async () => (await rows<{ student_id: string }>(tx, sql`select student_id from app_session_roster(${inside.id}::uuid)`)).some((x) => x.student_id === P1.studentId);
      const during = await on();
      const cancelled = await cancelPause({ tx }, c, { pauseId: done.pauseId, version: done.version });
      const after = await on();
      const again = await cancelPause({ tx }, c, { pauseId: done.pauseId, version: done.version + 1 });
      const change = await changePauseEnd({ tx }, c, { pauseId: done.pauseId, endsOn: "2027-01-12", version: done.version + 1 });
      const [row] = await rows<{ status: string; cancelled_by: string | null }>(tx, sql`select status, cancelled_by from pause where id = ${done.pauseId}`);
      const audit = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.pause_changed' and entity_id = ${done.pauseId}`);
      const periods = (await readPausePeriods(tx, [P1.enrolmentId])).get(P1.enrolmentId) ?? [];
      return { during, cancelled, after, again, change, row, audit, periods };
    });
    expect(r.during).toBe(false);
    expect(r.cancelled).toMatchObject({ ok: true, data: { cancelled: true } });
    expect(r.after).toBe(true);
    expect(r.again).toEqual({ ok: false, error: { code: "pause.cancelled" } });
    expect(r.change).toEqual({ ok: false, error: { code: "pause.cancelled" } });
    expect(r.row).toEqual({ status: "cancelled", cancelled_by: user("branch_manager").id });
    expect(r.audit.map((a) => a.data)).toEqual([{ enrolmentId: P1.enrolmentId, cancelled: true }]);
    expect(r.periods).toEqual([]);
  });

  it("an unknown pause is not_found, another branch's too, and a role without write is refused", async () => {
    const owner = ctx("owner");
    const bm = ctx("branch_manager");
    await inRollback(owner, async (tx) => {
      const other = await made(tx, owner, { startsOn: "2027-01-04", endsOn: "2027-01-10" }, P4.enrolmentId);
      await as(tx, bm);
      expect(await cancelPause({ tx }, bm, { pauseId: other.pauseId, version: other.version })).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await changePauseEnd({ tx }, bm, { pauseId: MISSING, endsOn: "2027-01-12", version: 0 })).toEqual({ ok: false, error: { code: "not_found" } });
      await as(tx, ctx("accountant"));
      expect(await refused(() => cancelPause({ tx }, ctx("accountant"), { pauseId: other.pauseId, version: other.version }))).toBeInstanceOf(ForbiddenError);
    });
  });

  it("changePauseEnd: a new end before yesterday is refused (past days stay paused), yesterday is allowed", async () => {
    const c = ctx("owner");
    const at = (day: string) => ({ tx: undefined as unknown as Tx, now: () => new Date(`${day}T05:00:00Z`) });
    const r = await inRollback(c, async (tx) => {
      const done = await made(tx, c, { startsOn: "2027-01-04", endsOn: "2027-01-10" });
      const tooEarly = await changePauseEnd({ ...at("2027-01-08"), tx }, c, { pauseId: done.pauseId, endsOn: "2027-01-06", version: done.version });
      const yesterday = await changePauseEnd({ ...at("2027-01-08"), tx }, c, { pauseId: done.pauseId, endsOn: "2027-01-07", version: done.version });
      const [row] = await rows<{ ends_on: string }>(tx, sql`select ends_on::text from pause where id = ${done.pauseId}`);
      return { tooEarly, yesterday, row };
    });
    expect(r.tooEarly).toMatchObject({ ok: false, error: { code: "pause.past_end", fields: { endsOn: "pause.past_end" } } });
    expect(r.yesterday).toMatchObject({ ok: true });
    expect(r.row.ends_on).toBe("2027-01-07");
  });

  it("endPauseToday: ends a running pause yesterday, cancels one that has not started, refuses one that is over", async () => {
    const c = ctx("owner");
    const at = (day: string) => ({ tx: undefined as unknown as Tx, now: () => new Date(`${day}T05:00:00Z`) });
    const r = await inRollback(c, async (tx) => {
      const run = async (day: string) => {
        const done = await made(tx, c, { startsOn: "2027-01-04", endsOn: "2027-01-10" });
        const res = await endPauseToday({ ...at(day), tx }, c, { pauseId: done.pauseId, version: done.version });
        const [row] = await rows<{ ends_on: string; status: string }>(tx, sql`select ends_on::text, status from pause where id = ${done.pauseId}`);
        // Clear the way for the next case: a cancelled or shortened pause no longer overlaps once cancelled.
        if (res.ok && !res.data.cancelled) await cancelPause({ tx }, c, { pauseId: done.pauseId, version: res.data.version });
        else if (!res.ok) await cancelPause({ tx }, c, { pauseId: done.pauseId, version: done.version });
        return { res, row };
      };
      return { running: await run("2027-01-07"), future: await run("2027-01-02"), over: await run("2027-02-01") };
    });
    expect(r.running.res).toMatchObject({ ok: true, data: { cancelled: false } });
    expect(r.running.row).toEqual({ ends_on: "2027-01-06", status: "active" });
    expect(r.future.res).toMatchObject({ ok: true, data: { cancelled: true } });
    expect(r.future.row.status).toBe("cancelled");
    expect(r.over.res).toEqual({ ok: false, error: { code: "pause.nothing_to_change" } });
  });
});

describe("the planned end of a month course (AC2) and the pause screen", () => {
  it("moves by the paused days with the setting on, stays with it off, and moves back when cancelled", async () => {
    const c = ctx("owner");
    const r = await inRollback(c, async (tx) => {
      const base = await getPlannedEnd(tx, E_MONTHS.id);
      const done = await made(tx, c, { startsOn: E_MONTHS.startDate, endsOn: E_MONTHS.startDate }, E_MONTHS.id);
      const on = await getPlannedEnd(tx, E_MONTHS.id);
      await setSetting(tx, c, "pauses.extend_month_courses", false);
      const off = await getPlannedEnd(tx, E_MONTHS.id);
      await setSetting(tx, c, "pauses.extend_month_courses", true);
      await cancelPause({ tx }, c, { pauseId: done.pauseId, version: done.version });
      const back = await getPlannedEnd(tx, E_MONTHS.id);
      return { base, on, off, back };
    });
    expect(r.base).toMatchObject({ billingUnit: "months", pausedDays: 0 });
    expect(r.base?.plannedEnd).toBeTruthy();
    expect(r.on?.pausedDays).toBe(1);
    const shifted = new Date(Date.parse(`${r.base!.plannedEnd}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    expect(r.on?.plannedEnd).toBe(shifted);
    expect(r.off).toMatchObject({ plannedEnd: r.base!.plannedEnd, pausedDays: 0, extendMonthCourses: false });
    expect(r.back?.plannedEnd).toBe(r.base!.plannedEnd);
  });

  it("a course sold by sessions has no planned end", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      expect((await getPlannedEnd(tx, P1.enrolmentId))?.plannedEnd).toBeNull();
    });
  });

  it("every staff role sees the dates through getPlannedEnd, never the reason", async () => {
    const owner = ctx("owner");
    await inRollback(owner, async (tx) => {
      await made(tx, owner, { startsOn: E_MONTHS.startDate, endsOn: E_MONTHS.startDate }, E_MONTHS.id);
      const sales = ctx("sales");
      await as(tx, sales);
      const periods = await readPausePeriods(tx, [E_MONTHS.id]);
      expect(periods.get(E_MONTHS.id)).toEqual([{ startsOn: E_MONTHS.startDate, endsOn: E_MONTHS.startDate }]);
      expect(await rows(tx, sql`select 1 from pause`)).toHaveLength(0); // the pause rows themselves stay hidden
    });
  });

  it("the screen: the accountant sees pauses read-only, a branch manager may pause, sales get none", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(bm, async (tx) => {
      await made(tx, bm);
      const end = (await getPlannedEnd(tx, P1.enrolmentId))!;
      const e = { id: P1.enrolmentId, branchId: B1, status: "active" };
      const asBm = await getPauseScreen({ tx }, bm, e, end);
      await as(tx, ctx("accountant"));
      const asAcc = await getPauseScreen({ tx }, ctx("accountant"), e, end);
      await as(tx, ctx("sales"));
      const asSales = await getPauseScreen({ tx }, ctx("sales"), e, end);
      return { asBm, asAcc, asSales };
    });
    expect(r.asBm).toMatchObject({ canWrite: true, canPause: true, maxDays: 60, billingUnit: "sessions" });
    expect(r.asBm?.pauses).toHaveLength(1);
    expect(r.asBm?.pauses[0]).toMatchObject({ startsOn: "2027-01-04", endsOn: "2027-01-10", days: 7, canChange: TODAY <= "2027-01-10" });
    expect(r.asAcc).toMatchObject({ canWrite: false, canPause: false });
    expect(r.asAcc?.pauses.every((p) => !p.canChange)).toBe(true);
    expect(r.asSales).toBeNull();
  });
});

describe("the returns list (AC3)", () => {
  it("lists a pause by its end date with where the student goes back to", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(bm, async (tx) => {
      await made(tx, bm, { startsOn: "2027-01-04", endsOn: "2027-01-10" });
      return listPauseReturns({ tx }, bm, { from: "2027-01-01", to: "2027-01-31" });
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const mine = r.data.items.filter((i) => i.enrolmentId === P1.enrolmentId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ endsOn: "2027-01-10", returnOn: "2027-01-11", state: "returns", alert: false, className: C1.name, branchId: B1 });
    expect(mine[0].nextSessionAt).toBeInstanceOf(Date);
    expect(mine[0].studentName).toBeTruthy();
  });

  it("alerts when the class has no session left, and when there is no class", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(bm, async (tx) => {
      await made(tx, bm, { startsOn: "2027-01-24", endsOn: "2027-01-30" });
      const ended = await listPauseReturns({ tx }, bm, { from: "2027-01-01", to: "2027-02-28" });
      await tx.execute(sql`update class_enrolment set left_on = '2027-01-02' where id = ${P1.id}`);
      const none = await listPauseReturns({ tx }, bm, { from: "2027-01-01", to: "2027-02-28" });
      return { ended, none };
    });
    const state = (x: typeof r.ended) => (x.ok ? x.data.items.find((i) => i.enrolmentId === P1.enrolmentId)?.state : null);
    expect(state(r.ended)).toBe("class_ended");
    expect(state(r.none)).toBe("no_class");
    expect(r.ended.ok && r.ended.data.items.find((i) => i.enrolmentId === P1.enrolmentId)?.alert).toBe(true);
  });

  it("is limited to the user's branches: another branch is refused, and the window is checked", async () => {
    const bm = ctx("branch_manager");
    await inRollback(bm, async (tx) => {
      expect(await refused(() => listPauseReturns({ tx }, bm, { branchId: B2 }))).toBeInstanceOf(ForbiddenError);
      expect(await listPauseReturns({ tx }, bm, { from: "2027-02-01", to: "2027-01-01" })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await listPauseReturns({ tx }, bm, { from: "2026-01-01", to: "2027-12-31" })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await listPauseReturns({ tx }, bm, { surprise: true })).toMatchObject({ ok: false });
    });
  });

  it("the owner sees every branch; the default window is 7 days back to 14 ahead", async () => {
    const owner = ctx("owner");
    const r = await inRollback(owner, async (tx) => listPauseReturns({ tx }, owner, {}));
    expect(r.ok && r.data.from < r.data.to).toBe(true);
    if (r.ok) {
      const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;
      expect(days(r.data.from, TODAY)).toBe(7);
      expect(days(TODAY, r.data.to)).toBe(14);
    }
  });
});

describe("the staff absence form skips paused days (slice B's sessionsInRange)", () => {
  it("a paused day has no session for the student, for the staff who record absences, and returns when the pause is cancelled", async () => {
    const owner = ctx("owner");
    const r = await inRollback(owner, async (tx) => {
      const inside = await sessionOn(tx, C1.id, "2027-01-04", "2027-01-10");
      const before = (await sessionsInRange(tx, P1.studentId, "2027-01-04", "2027-01-20", "Asia/Ho_Chi_Minh")).map((s) => s.id);
      const done = await made(tx, owner);
      const days: Record<string, string[]> = {};
      for (const role of ["owner", "branch_manager"] as const) {
        await as(tx, ctx(role));
        days[role] = (await sessionsInRange(tx, P1.studentId, "2027-01-04", "2027-01-20", "Asia/Ho_Chi_Minh")).map((s) => s.id);
      }
      await as(tx, owner);
      await cancelPause({ tx }, owner, { pauseId: done.pauseId, version: done.version });
      const after = (await sessionsInRange(tx, P1.studentId, "2027-01-04", "2027-01-20", "Asia/Ho_Chi_Minh")).map((s) => s.id);
      return { inside: inside.id, before, days, after };
    });
    expect(r.before).toContain(r.inside);
    for (const role of ["owner", "branch_manager"]) {
      expect(r.days[role], role).not.toContain(r.inside);
      expect(r.days[role].length, role).toBeGreaterThan(0); // sessions after the pause stay
    }
    expect(r.after).toEqual(r.before);
  });
});
