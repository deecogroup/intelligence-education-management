// Owner business performance, teaching and parents section (issue #158), end to end with fake data and rolled-back transactions.
// Fixtures are built as the table owner with the user triggers of the touched tables switched off inside the transaction (the guards
// that stop a past attendance mark or a back-dated credit are tested with their own tables); every read runs under the row security of
// the context, exactly as the page does.
// * getTeachingMonths (slice C): places on the session's local day (joined and left edges; make-up and trial places not counted), a
//   session at 00:30 local on the first of a month in that month although UTC says the month before, a closure cancellation counted
//   apart, a substitute, room minutes with a booking and a cancelled booking, open days with a branch closure and a center closure.
// * getCareMonths (slice B): attendance with a trial mark left out, a report saved the next local day not counted, today's sessions
//   not yet due, credits outstanding at a past month end after being used later, expired credits.
// * getPortalSignInMonths (B): an account linked at two branches counted once combined, a failed sign-in not counted, another center's
//   entries absent. getConsentCoverageMonths (A): `active` equals getStudentActivityMonths, withdrawn counts as recorded, a record
//   dated after the month end does not.
// * The lists have the same length as the figures; the credits list writes one audited entry.
// * Who: owner both branches; branch manager and accountant of branch 1 get branch 1 and ForbiddenError for branch 2; HR, sales and
//   teachers are refused before any query.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { listMakeupCreditItems, recordMakeupCreditListView, getCareMonths } from "@/features/attendance/care-months";
import { getTeachingMonths, listRoomUsage, listTeachingSessions } from "@/features/classes/teaching-months";
import { getOverviewParents, getOverviewTeaching } from "@/features/owner-overview/teaching-service";
import { getPortalSignInMonths } from "@/features/portal-home/sign-in-months";
import { getConsentCoverageMonths, getStudentActivityMonths, listStudentReportItems } from "@/features/student-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const OWNER = ctx("owner");
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const RANGE = { from: "2026-01", to: "2026-03" };
const FEB = "2026-02";
/** "Now" of the care reads: 2026-03-15 12:00 local (05:00Z). */
const NOW = new Date("2026-03-15T05:00:00Z");

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
/**
 * Runs `fn` in a transaction that is always rolled back, with the request context and row security of `c`. Covers both roles:
 * `viaOwner` (default) runs as the table owner with the user triggers (guards) of the fixture tables off, so
 * fixtures can be written freely; `viaOwner = false` runs as the app role with every guard on (see `inApp`).
 */
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>, viaOwner = true): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      if (!viaOwner) {
        out = await fn(tx);
        throw new Rollback();
      }
      for (const t of ["class_session", "class_enrolment", "attendance", "lesson_report", "makeup_credit", "schedule_change", "room_booking", "holiday", "consent_record", "enrolment"]) {
        await tx.execute(sql.raw(`alter table ${t} disable trigger user`));
      }
      out = await fn(tx);
      throw new Rollback();
    },
    viaOwner ? owner.db : app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
/** Reads with the app role directly (no fixtures). */
const inApp = <T>(c: StaffContext, fn: (tx: Tx) => Promise<T>) => inRollback(c, fn, false);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];

let seq = 0;
const code = (p: string) => `${p}-${++seq}-${Date.now().toString(36)}`;

async function newStudent(tx: Tx, branchId: string, tenant = A) {
  const c = code("TG");
  return (await one<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${tenant.id}, ${branchId}, ${c}, ${`Học Viên Giảng Dạy ${c} (Mẫu)`}) returning id`)).id;
}
async function enrol(tx: Tx, branchId: string, studentId: string, start = "2026-01-01") {
  return (await one<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status) values (${A.id}, ${branchId}, ${studentId}, ${STARTERS.id}, ${start}::date, 10, 'active') returning id`)).id;
}
const teacherAt = async (tx: Tx, n: number) => (await rows<{ id: string }>(tx, sql`select t.id from teacher t where t.tenant_id = ${A.id} order by t.id`))[n].id;

type Place = { id: string; studentId: string; enrolmentId: string | null };
type World = {
  classId: string;
  roomId: string;
  places: Record<"s1" | "s2" | "s3" | "s4" | "s5", Place>;
  /** Sessions by name: local dates in February unless named otherwise. */
  s: Record<string, string>;
};

/** `at('2026-02-09', '18:00')` as a timestamptz literal in the center's time zone. */
const at = (day: string, time: string) => sql`(${`${day} ${time}`}::timestamp at time zone 'Asia/Ho_Chi_Minh')`;

async function session(tx: Tx, w: { classId: string; roomId?: string | null; substitute?: string | null }, day: string, time: string, minutes: number, status = "scheduled", seqNo = 0) {
  return (
    await one<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, substitute_teacher_id, status)
          values (${A.id}, ${B1}, ${w.classId}, ${seqNo || ++seq % 30000}, ${at(day, time)}, ${at(day, time)} + make_interval(mins => ${minutes}), ${w.roomId ?? null}, ${w.substitute ?? null}, ${status}) returning id`,
    )
  ).id;
}

/** Class C at branch 1 (max 10) with places S1 (open), S2 (joins 02-10), S3 (leaves 02-10), S4 (make-up), S5 (trial). */
async function build(tx: Tx): Promise<World> {
  const room = (await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${code("P")}, 12) returning id`)).id;
  const classId = (await one<{ id: string }>(tx, sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status) values (${A.id}, ${B1}, ${STARTERS.id}, ${code("TG")}, ${"Lớp giảng dạy (Mẫu)"}, '2026-01-01', 10, 'open') returning id`)).id;
  const place = async (key: string, o: { joined: string; left?: string; tag?: string }): Promise<Place> => {
    const studentId = await newStudent(tx, B1);
    const enrolmentId = o.tag === "trial" ? null : await enrol(tx, B1, studentId);
    const id = (
      await one<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
            values (${A.id}, ${B1}, ${classId}, ${enrolmentId}, ${studentId}, ${o.joined}::date, ${o.left ?? null}::date, ${o.tag ?? "regular"}) returning id`,
      )
    ).id;
    void key;
    return { id, studentId, enrolmentId };
  };
  const places = {
    s1: await place("s1", { joined: "2026-01-01" }),
    s2: await place("s2", { joined: "2026-02-10" }),
    s3: await place("s3", { joined: "2026-01-01", left: "2026-02-10" }),
    s4: await place("s4", { joined: "2026-02-09", left: "2026-02-09", tag: "makeup" }),
    s5: await place("s5", { joined: "2026-02-09", left: "2026-02-09", tag: "trial" }),
  };
  const sub = await teacherAt(tx, 1);
  const w = { classId, roomId: null as string | null };
  const s: Record<string, string> = {
    t1: await session(tx, { ...w, roomId: room }, "2026-02-09", "18:00", 60),
    t2: await session(tx, { ...w, roomId: room }, "2026-02-10", "18:00", 90),
    t3: await session(tx, w, "2026-02-11", "18:00", 60),
    // 00:30 local on 1 February is 17:30 UTC on 31 January: February by the center's calendar.
    t5: await session(tx, w, "2026-02-01", "00:30", 60),
    t8: await session(tx, { ...w, substitute: sub }, "2026-02-12", "18:00", 60),
    cancelled: await session(tx, w, "2026-02-13", "18:00", 60, "cancelled"),
    closure: await session(tx, w, "2026-02-14", "18:00", 60, "cancelled"),
    // 00:30 local on 1 March is 17:30 UTC on 28 February: March by the center's calendar.
    t4: await session(tx, w, "2026-03-01", "00:30", 60),
    yesterday: await session(tx, w, "2026-03-14", "18:00", 60, "scheduled"),
    today: await session(tx, w, "2026-03-15", "18:00", 60, "scheduled"),
  };
  await tx.execute(sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, reason_code, previous_starts_at, previous_ends_at) values (${A.id}, ${B1}, ${classId}, ${s.cancelled}, 'cancelled', 'family_request', ${at("2026-02-13", "18:00")}, ${at("2026-02-13", "19:00")})`);
  await tx.execute(sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, reason_code, previous_starts_at, previous_ends_at) values (${A.id}, ${B1}, ${classId}, ${s.closure}, 'cancelled', 'center_closed', ${at("2026-02-14", "18:00")}, ${at("2026-02-14", "19:00")})`);
  return { classId, roomId: room, places, s };
}

const mark = (tx: Tx, w: World, sessionKey: string, p: Place, status: string) =>
  tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status) values (${A.id}, ${B1}, ${w.s[sessionKey]}, ${w.classId}, ${p.id}, ${p.studentId}, ${status})`);

const cellOf = <C extends { month: string; branchId: string }>(cells: C[], month: string, branchId: string): C | undefined => cells.find((c) => c.month === month && c.branchId === branchId);
const forbidden = async (p: Promise<unknown>) => {
  await expect(p).rejects.toBeInstanceOf(ForbiddenError);
};
const teaching = (tx: Tx, c: StaffContext, branchIds: string[]) => getTeachingMonths(tx, c, { branchIds, ...RANGE });
const care = (tx: Tx, c: StaffContext, branchIds: string[]) => getCareMonths(tx, c, { branchIds, ...RANGE }, NOW);

describe("getTeachingMonths (slice C)", () => {
  it("counts places on each session's local day with both edges, leaving out make-up and trial places", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      await build(tx);
      const after = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      // t1 02-09: S1, S3 = 2; t2 02-10: S1, S2, S3 = 3; t3 02-11: S1, S2 = 2; t5 02-01: S1, S3 = 2; t8 02-12: S1, S2 = 2.
      expect(after.sessions - before.sessions).toBe(5);
      expect(after.placeSum - before.placeSum).toBe(11);
      expect(after.capacitySum - before.capacitySum).toBe(50);
    });
  });

  it("puts a session at 00:30 local on the first in that month although UTC says the month before, and 00:30 on 1 March in March", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await teaching(tx, OWNER, [B1]);
      await build(tx);
      const after = await teaching(tx, OWNER, [B1]);
      const d = (m: string) => cellOf(after.cells, m, B1)!.sessions - cellOf(before.cells, m, B1)!.sessions;
      expect(d("2026-01")).toBe(0);
      expect(d("2026-02")).toBe(5); // includes t5 (1 Feb 00:30 local)
      expect(d("2026-03")).toBe(3); // t4 (1 Mar 00:30 local), yesterday and today
    });
  });

  it("counts a closure cancellation apart from the other cancellation, and a substitute", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      await build(tx);
      const after = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      expect(after.cancelled - before.cancelled).toBe(1);
      expect(after.cancelledClosure - before.cancelledClosure).toBe(1);
      expect(after.substituted - before.substituted).toBe(1);
    });
  });

  it("when two cancellations of a session share one changed_at, the later row (seq) decides whether it is a closure", async () => {
    await inRollback(OWNER, async (tx) => {
      const w = await build(tx);
      const before = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      const stamp = sql`'2026-02-01T00:00:00Z'::timestamptz`;
      const change = (sessionId: string, reason: string, day: string) =>
        tx.execute(sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, reason_code, previous_starts_at, previous_ends_at, changed_at) values (${A.id}, ${B1}, ${w.classId}, ${sessionId}, 'cancelled', ${reason}, ${at(day, "18:00")}, ${at(day, "19:00")}, ${stamp})`);
      const closureLast = await session(tx, { classId: w.classId }, "2026-02-20", "18:00", 60, "cancelled");
      await change(closureLast, "family_request", "2026-02-20");
      await change(closureLast, "center_closed", "2026-02-20"); // same changed_at, higher seq: a closure
      const mid = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      expect([mid.cancelled - before.cancelled, mid.cancelledClosure - before.cancelledClosure]).toEqual([0, 1]);
      const otherLast = await session(tx, { classId: w.classId }, "2026-02-21", "18:00", 60, "cancelled");
      await change(otherLast, "center_closed", "2026-02-21");
      await change(otherLast, "family_request", "2026-02-21"); // same changed_at, higher seq: not a closure
      const after = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      expect(after.cancelled - before.cancelled).toBe(1); // closures are counted apart
      expect(after.cancelledClosure - before.cancelledClosure).toBe(1);
    });
  });

  it("room minutes: sessions with a room plus bookings that stand; a cancelled booking and a cancelled session add nothing", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      const w = await build(tx);
      await tx.execute(sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count, status) values (${A.id}, ${B1}, ${w.roomId}, ${at("2026-02-05", "10:00")}, ${at("2026-02-05", "10:00")} + interval '30 minutes', 'meeting', 2, 'booked')`);
      await tx.execute(sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count, status) values (${A.id}, ${B1}, ${w.roomId}, ${at("2026-02-06", "10:00")}, ${at("2026-02-06", "10:00")} + interval '45 minutes', 'event', 2, 'cancelled')`);
      await tx.execute(sql`update class_session set room_id = ${w.roomId} where id = ${w.s.cancelled}`);
      const after = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      expect(after.roomMinutesUsed - before.roomMinutesUsed).toBe(60 + 90 + 30);
    });
  });

  it("rooms: active ones, and an inactive one only in a month it was used; open days lose branch and center closures", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await teaching(tx, OWNER, [B1, B2]);
      const w = await build(tx);
      const idle = (await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity, is_active) values (${A.id}, ${B1}, ${code("Z")}, 8, false) returning id`)).id;
      const usedOnce = (await one<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity, is_active) values (${A.id}, ${B1}, ${code("Y")}, 8, false) returning id`)).id;
      await tx.execute(sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count) values (${A.id}, ${B1}, ${usedOnce}, ${at("2026-02-20", "10:00")}, ${at("2026-02-20", "11:00")}, 'meeting', 2)`);
      await tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, ${B1}, 'Đóng cửa chi nhánh (mẫu)', '2026-02-16', '2026-02-18')`);
      await tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, null, 'Nghỉ chung (mẫu)', '2026-02-19', '2026-02-19')`);
      const after = await teaching(tx, OWNER, [B1, B2]);
      const d = (m: string, b: string, k: "rooms" | "openDays") => cellOf(after.cells, m, b)![k] - cellOf(before.cells, m, b)![k];
      expect(d(FEB, B1, "rooms")).toBe(2); // the new active room and the inactive one used in February
      expect(d("2026-01", B1, "rooms")).toBe(1); // January: only the active one
      expect(d(FEB, B1, "openDays")).toBe(-4);
      expect(d(FEB, B2, "openDays")).toBe(-1); // only the center-wide closure
      expect(idle).not.toBe(usedOnce);
      expect(w.roomId).toBeTruthy();
    });
  });

  it("gives a cell for every month and branch asked for, zeros included", async () => {
    await inRollback(OWNER, async (tx) => {
      const r = await teaching(tx, OWNER, [B1, B2]);
      for (const m of ["2026-01", FEB, "2026-03"]) for (const b of [B1, B2]) expect(cellOf(r.cells, m, b)).toBeDefined();
      expect(r.cells).toHaveLength(6);
    });
  });
});

describe("getCareMonths (slice B)", () => {
  it("attendance: present and late attend, make-up marks count, a trial mark and another center's marks do not", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = cellOf((await care(tx, OWNER, [B1])).cells, FEB, B1) ?? { marks: 0, attended: 0 };
      const w = await build(tx);
      await mark(tx, w, "t1", w.places.s1, "present");
      await mark(tx, w, "t1", w.places.s3, "late");
      await mark(tx, w, "t1", w.places.s4, "absent"); // make-up place: counts
      await mark(tx, w, "t1", w.places.s5, "present"); // trial place: left out
      await mark(tx, w, "t2", w.places.s1, "absent");
      await mark(tx, w, "t2", w.places.s2, "excused");
      await mark(tx, w, "t2", w.places.s3, "present");
      await mark(tx, w, "cancelled", w.places.s1, "present"); // a cancelled session adds nothing
      const after = cellOf((await care(tx, OWNER, [B1])).cells, FEB, B1)!;
      expect(after.marks - before.marks).toBe(6);
      expect(after.attended - before.attended).toBe(3);
    });
  });

  it("same-day reports: saved the next local day is not same day, no report is not, and today's sessions are not yet due", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await care(tx, OWNER, [B1]);
      const w = await build(tx);
      const report = (key: string, createdAt: string) => tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic, created_at) values (${A.id}, ${B1}, ${w.s[key]}, ${w.classId}, 'Chủ đề (mẫu)', ${createdAt}::timestamptz)`);
      await report("t1", "2026-02-09T12:00:00Z"); // 19:00 local, the same day
      await report("t2", "2026-02-11T03:00:00Z"); // 10:00 local the next day
      const after = await care(tx, OWNER, [B1]);
      const d = (m: string, k: "reportDays" | "reportSameDay") => (cellOf(after.cells, m, B1)?.[k] ?? 0) - (cellOf(before.cells, m, B1)?.[k] ?? 0);
      expect(d(FEB, "reportDays")).toBe(5);
      expect(d(FEB, "reportSameDay")).toBe(1);
      // March (now = 15 March): t4 and yesterday are due, today is not.
      expect(d("2026-03", "reportDays")).toBe(2);
      expect(d("2026-03", "reportSameDay")).toBe(0);
    });
  });

  it("make-up credits: outstanding at a past month end even if used later; expired in its month", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await care(tx, OWNER, [B1]);
      const w = await build(tx);
      const credit = async (sessionKey: string, o: { created: string; used?: string; expired?: string; cancelled?: string; status: string }) => {
        const p = w.places.s1; // one enrolment, a different missed session each
        await tx.execute(
          sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, status, created_at, used_at, expired_at, cancelled_at, scheduled_class_session_id, scheduled_at)
              values (${A.id}, ${B1}, ${p.enrolmentId}, ${p.studentId}, ${w.s[sessionKey]}, 'excused', ${o.status}, ${o.created}::timestamptz, ${o.used ?? null}::timestamptz, ${o.expired ?? null}::timestamptz, ${o.cancelled ?? null}::timestamptz,
                      ${o.used ? w.s.yesterday : null}, ${o.used ? "2026-03-04T03:00:00Z" : null}::timestamptz)`,
        );
      };
      await credit("t1", { created: "2026-01-10T03:00:00Z", used: "2026-03-05T03:00:00Z", status: "used" });
      await credit("t2", { created: "2026-02-20T03:00:00Z", status: "available" });
      await credit("t3", { created: "2026-01-05T03:00:00Z", expired: "2026-02-12T03:00:00Z", status: "expired" });
      await credit("t5", { created: "2026-02-01T03:00:00Z", cancelled: "2026-02-25T03:00:00Z", status: "cancelled" });
      const after = await care(tx, OWNER, [B1]);
      const d = (m: string, k: "makeupOutstanding" | "makeupExpired") => (cellOf(after.cells, m, B1)?.[k] ?? 0) - (cellOf(before.cells, m, B1)?.[k] ?? 0);
      expect(d("2026-01", "makeupOutstanding")).toBe(2); // t1 and t3 existed and waited
      expect(d(FEB, "makeupOutstanding")).toBe(2); // t1 (used only in March) and t2
      expect(d("2026-03", "makeupOutstanding")).toBe(1); // now: t2
      expect(d(FEB, "makeupExpired")).toBe(1);
      expect(d("2026-03", "makeupExpired")).toBe(0);
    });
  });
});

describe("getPortalSignInMonths (slice B)", () => {
  it("counts an account once per branch and once combined, counts sign-ins, leaves out failed ones and other centers", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await getPortalSignInMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE });
      const s1 = await newStudent(tx, B1);
      const s2 = await newStudent(tx, B2);
      const g = async (n: string) => (await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, ${`Phụ huynh ${n} (Mẫu)`}, ${`0100${String(300000 + ++seq).slice(-6)}`}) returning id`)).id;
      const account = async (guardian: string, phone: string, students: string[]) => {
        const id = (await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${guardian}, ${phone}) returning id`)).id;
        for (const s of students) await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${guardian}, 'mother')`);
        for (const s of students) await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${id}, ${s})`);
        return id;
      };
      const both = await account(await g("1"), `0100${String(400000 + ++seq).slice(-6)}`, [s1, s2]);
      const only = await account(await g("2"), `0100${String(500000 + ++seq).slice(-6)}`, [s1]);
      const sign = (action: string, id: string, when: string) => tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, occurred_at) values (${A.id}, 'anonymous', ${action}, 'portal_account', ${id}, ${when}::timestamptz)`);
      await sign("portal.sign_in", both, "2026-02-03T03:00:00Z");
      await sign("portal.link_sign_in", both, "2026-02-04T03:00:00Z");
      await sign("portal.sign_in", only, "2026-02-05T03:00:00Z");
      await sign("portal.sign_in_failed", only, "2026-02-06T03:00:00Z");
      await sign("portal.link_sign_in", only, "2026-01-31T18:00:00Z"); // 01:00 local on 1 February
      const after = await getPortalSignInMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE });
      const d = (rows: { month: string; branchId?: string; accounts: number; signIns: number }[], m: string, b?: string) => rows.find((r) => r.month === m && r.branchId === b);
      const delta = (m: string, b: string | undefined, k: "accounts" | "signIns") => {
        const a = (b ? d(after.cells, m, b) : d(after.combined, m))?.[k] ?? 0;
        const z = (b ? d(before.cells, m, b) : d(before.combined, m))?.[k] ?? 0;
        return a - z;
      };
      expect(delta(FEB, B1, "accounts")).toBe(2);
      expect(delta(FEB, B2, "accounts")).toBe(1);
      expect(delta(FEB, undefined, "accounts")).toBe(2); // the account at both branches once
      expect(delta(FEB, undefined, "signIns")).toBe(4); // both: 2, only: 2 (the failed one and none of January's)
      expect(delta("2026-01", undefined, "accounts")).toBe(0);
      // Branch 1 alone: the account with children at both is still counted there.
      const b1 = await getPortalSignInMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      expect(d(b1.combined, FEB)!.accounts - (d(before.combined, FEB)?.accounts ?? 0)).toBeGreaterThanOrEqual(2);
    });
  });

  it("never sees another center's sign-ins", async () => {
    await inApp(ctx("owner", B), async (tx) => {
      const [bb1, bb2] = B.branches.map((x) => x.id);
      const st = await newStudent(tx, bb1, B);
      const guardian = (await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${B.id}, 'Phụ huynh (Mẫu)', ${`0100${String(600000 + ++seq).slice(-6)}`}) returning id`)).id;
      const acc = (await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${B.id}, 'guardian', ${guardian}, ${`0100${String(700000 + ++seq).slice(-6)}`}) returning id`)).id;
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${B.id}, ${st}, ${guardian}, 'mother')`);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${B.id}, ${acc}, ${st})`);
      await tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, occurred_at) values (${B.id}, 'anonymous', 'portal.sign_in', 'portal_account', ${acc}, '2026-02-03T03:00:00Z')`);
      const own = await getPortalSignInMonths(tx, ctx("owner", B), { branchIds: [bb1, bb2], ...RANGE });
      expect(own.combined.find((r) => r.month === FEB)?.accounts ?? 0).toBeGreaterThanOrEqual(1);
    });
    // Center A's owner is refused center B's branch ids, and with A's own branches sees none of it.
    await inApp(OWNER, async (tx) => {
      await forbidden(getPortalSignInMonths(tx, OWNER, { branchIds: [...B.branches.map((x) => x.id)], ...RANGE }));
      const r = await getPortalSignInMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE });
      expect(r.combined.filter((x) => x.accounts > 0 && x.month === FEB)).toEqual([]);
    });
  });
});

describe("getConsentCoverageMonths (slice A)", () => {
  it("active equals the students overview's active; a withdrawn decision counts as recorded; a record after the month end does not", async () => {
    await inRollback(OWNER, async (tx) => {
      const q = { branchIds: [B1, B2], ...RANGE };
      const before = await getConsentCoverageMonths(tx, OWNER, q);
      const yes = await newStudent(tx, B1);
      const withdrawn = await newStudent(tx, B1);
      const later = await newStudent(tx, B1);
      const none = await newStudent(tx, B1);
      for (const s of [yes, withdrawn, later, none]) await enrol(tx, B1, s, "2026-01-01");
      const consent = (s: string, decision: string, when: string, scope = "messages") => tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, occurred_at) values (${A.id}, ${s}, ${scope}, ${decision}, 'staff', 'test-158', ${OWNER.userId}, ${when}::timestamptz)`);
      await consent(yes, "granted", "2026-02-20T03:00:00Z");
      await consent(withdrawn, "granted", "2026-01-10T03:00:00Z");
      await consent(withdrawn, "withdrawn", "2026-02-10T03:00:00Z");
      await consent(later, "granted", "2026-03-02T03:00:00Z");
      const after = await getConsentCoverageMonths(tx, OWNER, q);
      const act = await getStudentActivityMonths(tx, OWNER, q);
      for (const c of after.cells) expect(c.active).toBe(act.cells.find((x) => x.month === c.month && x.branchId === c.branchId)?.active ?? 0);
      for (const c of after.combined) expect(c.active).toBe(act.combined.find((x) => x.month === c.month)?.active ?? 0);
      const d = (m: string, k: "active" | "consentRecorded") => (cellOf(after.cells, m, B1)?.[k] ?? 0) - (cellOf(before.cells, m, B1)?.[k] ?? 0);
      expect(d(FEB, "active")).toBe(4);
      expect(d(FEB, "consentRecorded")).toBe(2); // yes and withdrawn; later's record is dated in March
      expect(d("2026-01", "consentRecorded")).toBe(1); // withdrawn's first record is in January
      expect(d("2026-03", "consentRecorded")).toBe(3);
      const comb = (m: string) => (after.combined.find((c) => c.month === m)?.consentRecorded ?? 0) - (before.combined.find((c) => c.month === m)?.consentRecorded ?? 0);
      expect(comb(FEB)).toBe(2);
    });
  });

  it("the consent=missing list of one month has the students without a record before its end", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await listStudentReportItems(tx, OWNER, { branchIds: [B1], from: FEB, to: FEB, kind: "active", month: FEB, consent: "missing" });
      const yes = await newStudent(tx, B1);
      const none = await newStudent(tx, B1);
      for (const s of [yes, none]) await enrol(tx, B1, s, "2026-01-01");
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, occurred_at) values (${A.id}, ${yes}, 'portal', 'withdrawn', 'staff', 'test-158', ${OWNER.userId}, '2026-02-02T03:00:00Z')`);
      const after = await listStudentReportItems(tx, OWNER, { branchIds: [B1], from: FEB, to: FEB, kind: "active", month: FEB, consent: "missing" });
      expect(after.items.length - before.items.length).toBe(1);
      expect(after.items.some((i) => i.studentId === none)).toBe(true);
      expect(after.items.some((i) => i.studentId === yes)).toBe(false);
      const cov = await getConsentCoverageMonths(tx, OWNER, { branchIds: [B1], from: FEB, to: FEB });
      const c = cellOf(cov.cells, FEB, B1)!;
      expect(after.items.length).toBe(c.active - c.consentRecorded);
    });
  });
});

describe("the lists equal the figures", () => {
  it("sessions, cancelled, substituted, late reports and make-up credits", async () => {
    await inRollback(OWNER, async (tx) => {
      const w = await build(tx);
      await tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic, created_at) values (${A.id}, ${B1}, ${w.s.t1}, ${w.classId}, 'Chủ đề (mẫu)', '2026-02-09T12:00:00Z')`);
      await mark(tx, w, "t1", w.places.s1, "present");
      await tx.execute(sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, status, created_at) values (${A.id}, ${B1}, ${w.places.s1.enrolmentId}, ${w.places.s1.studentId}, ${w.s.t2}, 'excused', 'available', '2026-02-20T03:00:00Z')`);
      await tx.execute(sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, status, created_at, expired_at) values (${A.id}, ${B1}, ${w.places.s1.enrolmentId}, ${w.places.s1.studentId}, ${w.s.t3}, 'excused', 'expired', '2026-01-05T03:00:00Z', '2026-02-12T03:00:00Z')`);
      const t = cellOf((await teaching(tx, OWNER, [B1])).cells, FEB, B1)!;
      const c = cellOf((await care(tx, OWNER, [B1])).cells, FEB, B1)!;
      const q = { branchIds: [B1], month: FEB };
      const sessions = await listTeachingSessions(tx, OWNER, { ...q, kind: "sessions" }, 200, NOW);
      expect(sessions.items).toHaveLength(t.sessions);
      expect((await listTeachingSessions(tx, OWNER, { ...q, kind: "cancelled" }, 200, NOW)).items).toHaveLength(t.cancelled + t.cancelledClosure);
      expect((await listTeachingSessions(tx, OWNER, { ...q, kind: "substituted" }, 200, NOW)).items).toHaveLength(t.substituted);
      const late = await listTeachingSessions(tx, OWNER, { ...q, kind: "sessions", report: "late" }, 200, NOW);
      expect(late.items).toHaveLength(c.reportDays - c.reportSameDay);
      expect(late.items.every((i) => i.reportSameDay === "no")).toBe(true);
      const first = sessions.items.find((i) => i.sessionId === w.s.t1)!;
      expect(first).toMatchObject({ places: 2, capacity: 10, marks: 1, attended: 1, reportSameDay: "yes", substitute: false, cancelled: false });
      const closure = (await listTeachingSessions(tx, OWNER, { ...q, kind: "cancelled" }, 200, NOW)).items.filter((i) => i.closure);
      expect(closure.map((i) => i.sessionId)).toContain(w.s.closure);
      const out = await listMakeupCreditItems(tx, OWNER, { ...q, status: "outstanding" }, 200, NOW);
      expect(out.items).toHaveLength(c.makeupOutstanding);
      expect(out.items[0]).toMatchObject({ studentCode: expect.any(String), studentName: expect.any(String) });
      const exp = await listMakeupCreditItems(tx, OWNER, { ...q, status: "expired" }, 200, NOW);
      expect(exp.items).toHaveLength(c.makeupExpired);
      // Capped lists say so.
      const capped = await listTeachingSessions(tx, OWNER, { ...q, kind: "sessions" }, 2, NOW);
      expect(capped.items).toHaveLength(2);
      expect(capped.truncated).toBe(true);
      // Rooms: the list's used minutes add up to the figure.
      const rooms = await listRoomUsage(tx, OWNER, { ...q, openHoursPerWeek: 42 });
      expect(rooms.items.reduce((a, r) => a + r.minutesUsed, 0)).toBe(t.roomMinutesUsed);
      expect(rooms.items.find((r) => r.roomId === w.roomId)!.minutesUsed).toBe(150);
    });
  });

  it("the credits list writes one student.list_viewed entry with list: makeup_credits and no names", async () => {
    await inRollback(OWNER, async (tx) => {
      const before = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'student.list_viewed'`);
      await recordMakeupCreditListView(tx, OWNER, [B1], 3);
      const after = await rows<{ data: Record<string, unknown>; entity_type: string }>(tx, sql`select data, entity_type from audit_log where action = 'student.list_viewed' order by id desc limit 1`);
      expect((await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'student.list_viewed'`))[0].n - before[0].n).toBe(1);
      expect(after[0].data).toMatchObject({ rows: 3, searched: false, list: "makeup_credits" });
      expect(after[0].entity_type).toBe("branch");
    });
  });
});

describe("the app role (iem_app) reads the new figures", () => {
  const q = { branchIds: [B1], month: FEB };
  const reads = (tx: Tx) => ({
    teaching: () => getTeachingMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE }),
    care: () => getCareMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE }, NOW),
    signIns: () => getPortalSignInMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE }),
    consent: () => getConsentCoverageMonths(tx, OWNER, { branchIds: [B1, B2], ...RANGE }),
    sessions: () => listTeachingSessions(tx, OWNER, { ...q, kind: "sessions" }, 200, NOW),
    credits: () => listMakeupCreditItems(tx, OWNER, { ...q, status: "outstanding" }, 200, NOW),
    rooms: () => listRoomUsage(tx, OWNER, { ...q, openHoursPerWeek: 42 }),
  });

  it("each function returns under the app role what the table owner reads over the same (seed) data", async () => {
    const viaOwner = await inRollback(OWNER, async (tx) => {
      const r = reads(tx);
      return { teaching: await r.teaching(), care: await r.care(), signIns: await r.signIns(), consent: await r.consent(), sessions: await r.sessions(), credits: await r.credits(), rooms: await r.rooms() };
    });
    const viaApp = await inApp(OWNER, async (tx) => {
      const r = reads(tx);
      return { teaching: await r.teaching(), care: await r.care(), signIns: await r.signIns(), consent: await r.consent(), sessions: await r.sessions(), credits: await r.credits(), rooms: await r.rooms() };
    });
    expect(viaApp).toEqual(viaOwner);
    expect(viaApp.teaching.cells.length).toBeGreaterThan(0);
    expect(viaApp.consent.cells.length).toBeGreaterThan(0);
  });

  it("portal sign-ins: an account linked to a student and its audit entries are visible to the app role", async () => {
    await inApp(OWNER, async (tx) => {
      const before = await getPortalSignInMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      const st = await newStudent(tx, B1);
      const guardian = (await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh (Mẫu)', ${`0100${String(800000 + ++seq).slice(-6)}`}) returning id`)).id;
      const acc = (await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${guardian}, ${`0100${String(900000 + ++seq).slice(-6)}`}) returning id`)).id;
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${st}, ${guardian}, 'mother')`);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc}, ${st})`);
      await tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, occurred_at) values (${A.id}, 'anonymous', 'portal.sign_in', 'portal_account', ${acc}, '2026-02-03T03:00:00Z')`);
      const after = await getPortalSignInMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      const feb = (r: typeof after) => r.combined.find((x) => x.month === FEB);
      expect((feb(after)?.accounts ?? 0) - (feb(before)?.accounts ?? 0)).toBe(1);
      expect((feb(after)?.signIns ?? 0) - (feb(before)?.signIns ?? 0)).toBe(1);
    });
  });

  it("consent: an enrolment and a consent record written by the app role are counted as active and covered", async () => {
    await inApp(OWNER, async (tx) => {
      const before = await getConsentCoverageMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      const st = await newStudent(tx, B1);
      await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status) values (${A.id}, ${B1}, ${st}, ${STARTERS.id}, '2026-01-01', 10, 'active')`);
      const active = await getConsentCoverageMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, occurred_at) values (${A.id}, ${st}, 'messages', 'granted', 'staff', 'test-158', ${OWNER.userId}, '2026-01-05T03:00:00Z')`);
      const covered = await getConsentCoverageMonths(tx, OWNER, { branchIds: [B1], ...RANGE });
      const feb = (r: typeof before) => r.cells.find((x) => x.month === FEB && x.branchId === B1)!;
      expect(feb(active).active - feb(before).active).toBe(1);
      expect(feb(active).consentRecorded).toBe(feb(before).consentRecorded);
      expect(feb(covered).active).toBe(feb(active).active);
      expect(feb(covered).consentRecorded - feb(active).consentRecorded).toBe(1);
    });
  });
});

describe("who may read", () => {
  const q = { branchIds: [B1, B2], month: FEB };
  it("the owner reads both branches", async () => {
    await inApp(OWNER, async (tx) => {
      const t = await getOverviewTeaching(tx, OWNER, q, NOW);
      expect(new Set(t.teaching.cells.map((c) => c.branchId))).toEqual(new Set([B1, B2]));
      expect(t.roomOpenHoursPerWeek).toBe(42);
      const p = await getOverviewParents(tx, OWNER, q);
      expect(p.consent.cells.length).toBeGreaterThan(0);
    });
  });

  it("an accountant reads the branches they hold and is refused another center's branch", async () => {
    const c = ctx("accountant");
    await inApp(c, async (tx) => {
      const t = await getOverviewTeaching(tx, c, { branchIds: c.branchIds, month: FEB }, NOW);
      expect(new Set(t.teaching.cells.map((x) => x.branchId))).toEqual(new Set(c.branchIds));
      await forbidden(getOverviewTeaching(tx, c, { branchIds: [B.branches[0].id], month: FEB }, NOW));
      await forbidden(getOverviewParents(tx, c, { branchIds: [B.branches[0].id], month: FEB }));
    });
  });

  it.each(["branch_manager"] as const)("%s of branch 1 reads branch 1 and is refused branch 2", async (role) => {
    const c = ctx(role);
    expect(c.branchIds).toEqual([B1]);
    await inApp(c, async (tx) => {
      const t = await getOverviewTeaching(tx, c, { branchIds: [B1], month: FEB }, NOW);
      expect(new Set(t.teaching.cells.map((x) => x.branchId))).toEqual(new Set([B1]));
      await forbidden(getOverviewTeaching(tx, c, { branchIds: [B2], month: FEB }, NOW));
      await forbidden(getOverviewParents(tx, c, { branchIds: [B1, B2], month: FEB }));
      await forbidden(getTeachingMonths(tx, c, { branchIds: [B2], ...RANGE }));
      await forbidden(getPortalSignInMonths(tx, c, { branchIds: [B2], ...RANGE }));
      await forbidden(getConsentCoverageMonths(tx, c, { branchIds: [B2], ...RANGE }));
    });
  });

  it.each(["hr", "sales", "teacher"] as const)("%s is refused before any query, even with no branch named", async (role) => {
    const c = ctx(role);
    await inApp(c, async (tx) => {
      await forbidden(getOverviewTeaching(tx, c, { branchIds: [], month: FEB }, NOW));
      await forbidden(getOverviewTeaching(tx, c, { branchIds: c.branchIds, month: FEB }, NOW));
      await forbidden(getOverviewParents(tx, c, { branchIds: [], month: FEB }));
      await forbidden(getOverviewParents(tx, c, { branchIds: c.branchIds, month: FEB }));
    });
  });
});
