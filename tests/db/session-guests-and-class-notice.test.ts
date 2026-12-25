// Session guests and class change notices (issue #399 items 1 and 7, migration 0168; owner decisions
// of 2026-12-23; defaults rows 316, 412-416). Item 1: a session that is cancelled, moved to another
// day or replaced by a regeneration undoes its booked make-ups and trial places; the services name
// those guests before and after, nobody messages them, a same-day change keeps them; a released
// trial makes its lead due for a call today (row 412, 2026-12-25). Item 7: one
// `class_update` log row per class save, told to the enrolled families only when staff ask for it.
// Runs as the APP role under row-level security; every case rolls back. Classes are in 2030, far
// from the seed's.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createClass, previewClassClashes, updateClass, type ClassSaved } from "@/features/classes/service";
import { cancelSession, getClassChangeHistory, moveSession, previewSessionChange, type SessionChangePreview, type SessionChangeSaved } from "@/features/classes/session-changes";
import { listSessionGuests } from "@/features/classes/session-guests";
import type { ClassClashPreview } from "@/features/clashes/types";
import { confirmClosureReplan, previewClosureReplan } from "@/features/holidays/replan";
import { onTrialsReleased } from "@/features/trials/released";
import { collectScheduleNotices } from "@/jobs/schedule-notices";
import type { StaffContext } from "@/lib/auth/session";
import type { Result } from "@/lib/errors";
import { templateValues, type RenderValues } from "@/lib/messaging/queue/values";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ROLLBACK_0164, DOWN_0164 } from "./rollback-0164";
import { DOWN_0165, REAPPLY_0165, ROLLBACK_0165, UP_0165 } from "./rollback-0165";
import { DOWN_0167, REAPPLY_0167, ROLLBACK_0167, UP_0167 } from "./rollback-0167";
import { CLEAR_0168, DOWN_0168, REAPPLY_0168, ROLLBACK_0168 } from "./rollback-0168";
import { ROLLBACK_0169 } from "./rollback-0169";

const flag = vi.hoisted(() => ({ on: true }));
vi.mock("@/lib/messaging/schedule-messages-flag", () => ({ scheduleMessagesEnabled: () => flag.on }));

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const { rooms, teachers } = A.records.schedule;
const [starters] = A.records.courses;
const [T1, T2] = teachers;
const R1 = rooms.find((r) => r.branchId === B1 && r.capacity === 12)!;
const R2 = rooms.find((r) => r.branchId === B1 && r.capacity === 16)!;
const NOW = new Date("2030-03-01T00:00:00Z");
const deps = (tx: Tx) => ({ tx, now: () => NOW });
/** Local Vietnam time to a UTC ISO instant. */
const at = (date: string, time: string) => new Date(new Date(`${date}T${time}:00Z`).getTime() - 7 * 3600_000).toISOString();

const ctx = (role: StaffRole, t = A): StaffContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const owner = ctx("owner");
const bm = ctx("branch_manager"); // branch 1
const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) };

let app: { db: Db; close: () => Promise<void> };
let own: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  own = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await own?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
const ok = <T,>(r: Result<T>): T => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.data;
};
/** The database's refusal of a statement: its constraint name or SQLSTATE. */
async function refused(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  try {
    await tx.transaction(async (sp) => void (await sp.execute(q)));
  } catch (e) {
    const err = e as { cause?: { code?: string; constraint_name?: string } };
    return err.cause?.constraint_name ?? err.cause?.code ?? "?";
  }
  return "accepted";
}

let seq = 0;
const tag = () => `${Date.now().toString(36)}${++seq}`;
const MON_WED = [
  { weekday: 1, startTime: "18:00", endTime: "19:30" },
  { weekday: 3, startTime: "18:00", endTime: "19:30" },
];
const TWICE_MONDAY = [
  { weekday: 1, startTime: "18:00", endTime: "19:00" },
  { weekday: 1, startTime: "19:15", endTime: "20:15" },
];
const classInput = (over: Record<string, unknown> = {}) => ({
  branchId: B1,
  courseId: starters.id,
  code: `GN-${tag()}`,
  name: "Lớp Khách Một Ngày (Mẫu)",
  startDate: "2030-03-04", // a Monday
  slots: MON_WED,
  teacherId: T1.id,
  roomId: R1.id,
  maxStudents: 10,
  minStudents: 4,
  ...over,
});
type Made = { id: string; input: ReturnType<typeof classInput>; sessions: { id: string; starts_at: string; ends_at: string; version: number; room_id: string }[] };
const sessionsOf = (tx: Tx, classId: string) =>
  rows<Made["sessions"][number]>(tx, sql`select id::text, starts_at::text, ends_at::text, version::int, room_id::text from class_session where class_id = ${classId} order by starts_at`);
async function makeClass(tx: Tx, over: Record<string, unknown> = {}): Promise<Made> {
  await as(tx, bm);
  const input = classInput(over);
  const { id } = ok(await createClass({ tx }, bm, input));
  return { id, input, sessions: await sessionsOf(tx, id) };
}
const omit = (o: Record<string, unknown>, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
/** The part of an edit the clash preview takes. */
const previewOf = (edit: Record<string, unknown>) => omit(edit, "version", "status", "name", "code", "minStudents");
/** What the class form sends for an edit: everything as it is, with `over`. */
async function editOf(tx: Tx, c: Made, over: Record<string, unknown> = {}) {
  const rest = omit(c.input, "branchId", "courseId");
  const { version, status } = await one<{ version: number; status: string }>(tx, sql`select version::int, status from class where id = ${c.id}`);
  return { ...rest, id: c.id, version, status, ...over };
}
const save = async (tx: Tx, c: Made, over: Record<string, unknown>, by: StaffContext = bm): Promise<ClassSaved> => {
  await as(tx, by);
  return ok(await updateClass({ tx }, by, await editOf(tx, c, over)));
};

/** A lead with a trial place on the local day of the session. */
async function trialGuest(tx: Tx, c: Made, session = c.sessions[0]): Promise<{ studentId: string; name: string; placeId: string }> {
  await as(tx, owner);
  const name = `Học Viên Học Thử ${tag()} (Mẫu)`;
  const s = await one<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name, status) values (${A.id}, ${B1}, ${`GT-${tag()}`}, ${name}, 'lead') returning id::text`);
  await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${s.id}, ${B1})`);
  const p = await one<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        select ${A.id}, ${B1}, ${c.id}, null, ${s.id}, d, d, 'trial'
          from (select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date as d from class_session where id = ${session.id}) x returning id::text`,
  );
  return { studentId: s.id, name, placeId: p.id };
}
/** An enrolled student with a regular place; `consent`: the family's answer about messages (none: not asked). */
async function enrolled(tx: Tx, c: Made, consent: "granted" | "withdrawn" | null = "granted", leftOn: string | null = null): Promise<{ studentId: string; enrolmentId: string }> {
  await as(tx, owner);
  const s = await one<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B1}, ${`GE-${tag()}`}, ${`Học Viên Lớp ${seq} (Mẫu)`}) returning id::text`);
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${s.id}, ${starters.id}, '2026-11-02', 24) returning id::text`,
  );
  await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
    values (${A.id}, ${B1}, ${c.id}, ${e.id}, ${s.id}, '2026-11-02', ${leftOn}::date)`);
  if (consent) {
    await tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, note)
      values (${A.id}, ${s.id}, 'messages', ${consent}, 'staff', 'test-399', ${owner.userId}, 'mẫu')`);
  }
  return { studentId: s.id, enrolmentId: e.id };
}
/** A student of another class with an earned credit booked into the session. */
async function makeupGuest(tx: Tx, c: Made, session = c.sessions[0]): Promise<{ studentId: string; creditId: string; enrolmentId: string }> {
  await as(tx, owner);
  const home = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${starters.id}, ${`GH-${tag()}`}, 'Lớp gốc (Mẫu)', ${T1.id}, '2026-11-02', 12, 'open') returning id::text`,
  );
  const { studentId, enrolmentId } = await enrolled(tx, { id: home.id } as Made, null);
  const missed = await one<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
        values (${A.id}, ${B1}, ${home.id}, 1, now() - interval '2 days', now() - interval '2 days' + interval '90 minutes', 'taught') returning id::text`,
  );
  await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
    select ${A.id}, ${B1}, ${missed.id}, ${home.id}, id, student_id, 'excused' from class_enrolment where class_id = ${home.id}`);
  const credit = await one<{ id: string }>(tx, sql`select credit_id::text as id from app_makeup_credit_sync_marks(${missed.id}::uuid, array[${studentId}]::uuid[])`);
  await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag, makeup_credit_id)
    select ${A.id}, ${B1}, ${c.id}, ${enrolmentId}, ${studentId}, d, d, 'makeup', ${credit.id}
      from (select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date as d from class_session where id = ${session.id}) x`);
  await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${session.id}, version = version + 1 where id = ${credit.id}`);
  return { studentId, creditId: credit.id, enrolmentId };
}
/** Whether the bookings still stand, and the trial releases in the audit log. */
async function bookings(tx: Tx, c: Made, creditId: string) {
  await as(tx, owner);
  const places = await rows<{ tag: string }>(tx, sql`select tag from class_enrolment where class_id = ${c.id} and tag <> 'regular' order by tag`);
  const credit = await one<{ status: string; session: string | null }>(tx, sql`select status, scheduled_class_session_id::text as session from makeup_credit where id = ${creditId}`);
  const audits = await rows<{ entity_id: string; data: Record<string, unknown> }>(tx, sql`select entity_id::text, data from audit_log where action = 'trial.cancelled' and data->>'classId' = ${c.id}`);
  return { places: places.map((p) => p.tag), credit: credit.status, audits };
}

/** The notice job as the system actor, `minutes` after now. */
async function runJob(tx: Tx, minutes = 11) {
  await as(tx, system);
  return collectScheduleNotices(tx, system, { sendDeliver: async () => {} }, new Date(Date.now() + minutes * 60_000));
}
type Msg = { id: string; student_id: string; class_id: string | null };
const noticeMessages = (tx: Tx, classId: string) =>
  rows<Msg>(
    tx,
    sql`select m.id::text, m.student_id::text, n.class_id::text from message m join schedule_notice n on n.id = m.related_id
         where m.message_type = 'schedule_change' and exists (
           select 1 from schedule_notice_change l join schedule_change c on c.id = l.schedule_change_id where l.notice_id = n.id and c.class_id = ${classId})
         order by n.formed_at, m.id`,
  );
type Rendered = { cancelled: boolean; related_ok: boolean; change_kind: string | null; change_count: number | null; session_starts_at: string | null; class_name: string | null };
const rendered = (tx: Tx, id: string) =>
  one<Rendered>(tx, sql`select cancelled, related_ok, change_kind, change_count, session_starts_at::text, class_name from app_message_render_values(${id}::uuid)`);
const phrase = (r: Rendered) =>
  templateValues(
    { ...({ relatedOk: true, cancelled: false } as RenderValues), changeKind: r.change_kind, changeCount: r.change_count, sessionStartsAt: new Date(r.session_starts_at!).toISOString(), previousStartsAt: null },
    { recipientKind: "guardian", timeZone: "Asia/Ho_Chi_Minh", params: {}, link: null },
  );
type LogRow = { id: string; class_session_id: string | null; notify_families: boolean; notify_student_count: number | null; changed_by: string };
const classRows = (tx: Tx, classId: string) =>
  rows<LogRow>(tx, sql`select id::text, class_session_id::text, notify_families, notify_student_count, changed_by::text from schedule_change where class_id = ${classId} and kind = 'class_update' order by seq`);

const guestKeys = (g: { kind: string; outcome: string; studentId: string }[]) => g.map((x) => [x.kind, x.outcome, x.studentId]).sort();

// ===== Item 1 ====================================================================================
describe("guests of a moved or cancelled session (item 1)", () => {
  it.each(["move", "cancel"] as const)("%s to another day / cancel: names both, undoes both bookings, audits the trial", async (kind) => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const trial = await trialGuest(tx, c);
      const makeup = await makeupGuest(tx, c);
      const [s] = c.sessions;
      const move = { id: s.id, startsAt: at("2030-03-05", "18:00"), endsAt: at("2030-03-05", "19:30"), roomId: R1.id, teacherId: T1.id };
      await as(tx, bm);
      const preview = ok<SessionChangePreview>(await previewSessionChange(tx, bm, kind === "move" ? { action: "move", ...move } : { action: "cancel", id: s.id }, NOW));
      const before = await bookings(tx, c, makeup.creditId);
      await as(tx, bm);
      const saved: SessionChangeSaved = ok(
        kind === "move"
          ? await moveSession(deps(tx), bm, { ...move, version: s.version })
          : await cancelSession(deps(tx), bm, { id: s.id, version: s.version, reasonCode: "teacher_unavailable" }),
      );
      const after = await bookings(tx, c, makeup.creditId);
      return { trial, makeup, preview, before, saved, after, sessionId: s.id };
    });
    const expected = [
      ["makeup", "released", r.makeup.studentId],
      ["trial", "released", r.trial.studentId],
    ];
    expect(guestKeys(r.preview.guests)).toEqual(expected);
    expect(r.before).toMatchObject({ places: ["makeup", "trial"], credit: "scheduled", audits: [] }); // the preview writes nothing
    expect(guestKeys(r.saved.guests)).toEqual(expected);
    expect(r.saved.guests.find((g) => g.kind === "trial")).toMatchObject({
      studentName: r.trial.name, placeId: r.trial.placeId, creditId: null, classSessionId: r.sessionId, day: "2030-03-04", startsAt: at("2030-03-04", "18:00"),
    });
    expect(r.saved.guests.find((g) => g.kind === "makeup")).toMatchObject({ creditId: r.makeup.creditId, enrolmentId: r.makeup.enrolmentId });
    expect(r.after).toMatchObject({ places: [], credit: "available" });
    expect(r.after.audits).toEqual([
      { entity_id: r.trial.placeId, data: expect.objectContaining({ studentId: r.trial.studentId, trialOn: "2030-03-04", cause: kind === "move" ? "session_moved" : "session_cancelled" }) },
    ]);
    expect(JSON.stringify(r.after.audits)).not.toContain(r.trial.name);
  });

  it("a cancelled session tomorrow: the enrolled family is messaged as before, the guests are not", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      // Owner setup: the first session within the message horizon (the guests are booked on its new day).
      await as(tx, owner);
      await tx.execute(sql`update class_session set starts_at = date_trunc('hour', now()) + interval '3 days', ends_at = date_trunc('hour', now()) + interval '3 days 90 minutes', room_id = null, teacher_id = null where id = ${c.sessions[0].id}`);
      const trial = await trialGuest(tx, c);
      const makeup = await makeupGuest(tx, c);
      const regular = await enrolled(tx, c);
      await as(tx, bm);
      ok(await cancelSession({ tx }, bm, { id: c.sessions[0].id, version: 1, reasonCode: "other", addReplacement: false }));
      await runJob(tx);
      return { trial, makeup, regular, told: (await noticeMessages(tx, c.id)).map((m) => m.student_id) };
    });
    expect(r.told).toEqual([r.regular.studentId]);
  });

  it("a same-day change (time, room, teacher) keeps the bookings and lists nobody", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await trialGuest(tx, c);
      const makeup = await makeupGuest(tx, c);
      const [s] = c.sessions;
      const move = { id: s.id, startsAt: at("2030-03-04", "08:00"), endsAt: at("2030-03-04", "09:30"), roomId: R2.id, teacherId: T2.id };
      await as(tx, bm);
      const preview = ok(await previewSessionChange(tx, bm, { action: "move", ...move }, NOW));
      const saved = ok(await moveSession(deps(tx), bm, { ...move, version: s.version }));
      return { preview: preview.guests, saved: saved.guests, after: await bookings(tx, c, makeup.creditId) };
    });
    expect(r.preview).toEqual([]);
    expect(r.saved).toEqual([]);
    expect(r.after).toEqual({ places: ["makeup", "trial"], credit: "scheduled", audits: [] });
  });

  it("two sessions that day: the trial stays (listed as kept) until the last of them goes; the make-up belongs to its session", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx, { slots: TWICE_MONDAY });
      const trial = await trialGuest(tx, c);
      const makeup = await makeupGuest(tx, c);
      const [s1, s2] = c.sessions;
      await as(tx, bm);
      const preview = ok(await previewSessionChange(tx, bm, { action: "cancel", id: s1.id, addReplacement: false }, NOW));
      const first = ok(await cancelSession(deps(tx), bm, { id: s1.id, version: 1, reasonCode: "other", addReplacement: false }));
      const mid = await bookings(tx, c, makeup.creditId);
      await as(tx, bm);
      const second = ok(await cancelSession(deps(tx), bm, { id: s2.id, version: 1, reasonCode: "other", addReplacement: false }));
      return { trial, makeup, preview, first, mid, second, end: await bookings(tx, c, makeup.creditId) };
    });
    const firstTime = [
      ["makeup", "released", r.makeup.studentId],
      ["trial", "kept", r.trial.studentId],
    ];
    expect(guestKeys(r.preview.guests)).toEqual(firstTime);
    expect(guestKeys(r.first.guests)).toEqual(firstTime);
    expect(r.mid).toEqual({ places: ["trial"], credit: "available", audits: [] });
    expect(guestKeys(r.second.guests)).toEqual([["trial", "released", r.trial.studentId]]);
    expect(r.end.places).toEqual([]);
    expect(r.end.audits).toHaveLength(1);
  });

  it("a statement cancelling both sessions of the day at once releases the trial too", async () => {
    const places = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx, { slots: TWICE_MONDAY });
      await trialGuest(tx, c);
      await as(tx, bm);
      await tx.execute(sql`update class_session set status = 'cancelled' where id in (${c.sessions[0].id}, ${c.sessions[1].id})`);
      return rows(tx, sql`select 1 from class_enrolment where class_id = ${c.id}`);
    });
    expect(places).toEqual([]);
  });

  it("a closure re-plan names and audits the guests of the sessions it cancels", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const trial = await trialGuest(tx, c);
      const makeup = await makeupGuest(tx, c);
      await as(tx, owner);
      const h = await one<{ id: string }>(tx, sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, ${B1}, 'Nghỉ mẫu', '2030-03-04', '2030-03-04') returning id::text`);
      const preview = ok(await previewClosureReplan(tx, owner, { holidayId: h.id }, NOW));
      const done = ok(await confirmClosureReplan(deps(tx), owner, { holidayId: h.id, version: preview.holidayVersion, sessionIds: preview.classes.flatMap((x) => x.sessions.map((s) => s.id)) }));
      return { trial, makeup, guests: done.guests, after: await bookings(tx, c, makeup.creditId) };
    });
    expect(guestKeys(r.guests)).toEqual([
      ["makeup", "released", r.makeup.studentId],
      ["trial", "released", r.trial.studentId],
    ]);
    expect(r.after).toMatchObject({ places: [], credit: "available" });
    expect(r.after.audits[0].data).toMatchObject({ cause: "session_cancelled" });
  });

  it.each([
    ["timetable", { slots: [{ weekday: 1, startTime: "18:00", endTime: "19:30" }, { weekday: 4, startTime: "18:00", endTime: "19:30" }] }],
    ["start date", { startDate: "2030-03-11" }],
  ])("a %s change regenerates the sessions and releases every guest, also on a day that keeps a lesson", async (_what, over) => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const later = c.sessions[4]; // a Monday two weeks on: the new plan has a lesson that day again
      const trial = await trialGuest(tx, c, later);
      const makeup = await makeupGuest(tx, c, later);
      await as(tx, bm);
      const rest = previewOf(await editOf(tx, c, over));
      const preview = ok<ClassClashPreview>(await previewClassClashes(tx, bm, rest, NOW));
      const saved = await save(tx, c, over);
      return { trial, makeup, preview, saved, after: await bookings(tx, c, makeup.creditId) };
    });
    const expected = [
      ["makeup", "released", r.makeup.studentId],
      ["trial", "released", r.trial.studentId],
    ];
    expect(guestKeys(r.preview.guests)).toEqual(expected);
    expect(guestKeys(r.saved.guests)).toEqual(expected);
    expect(r.after).toMatchObject({ places: [], credit: "available" });
    expect(r.after.audits[0].data).toMatchObject({ cause: "class_rescheduled" });
  });

  it("a teacher or room change of the class keeps every booking", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await trialGuest(tx, c);
      const makeup = await makeupGuest(tx, c);
      const saved = await save(tx, c, { roomId: R2.id, teacherId: T2.id });
      return { saved, after: await bookings(tx, c, makeup.creditId) };
    });
    expect(r.saved.guests).toEqual([]);
    expect(r.after).toEqual({ places: ["makeup", "trial"], credit: "scheduled", audits: [] });
  });

  it("tenant and role: another center or branch lists nobody; HR, accountant and teacher get no preview", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await trialGuest(tx, c);
      await makeupGuest(tx, c);
      const scope = { sessionIds: [c.sessions[0].id] };
      const out: Record<string, unknown> = {};
      const otherOwner = ctx("owner", B);
      await as(tx, otherOwner);
      out.otherTenant = await listSessionGuests(tx, otherOwner, scope);
      out.forgedTenant = await listSessionGuests(tx, owner, scope); // tenant A in the query, tenant B in the database context
      const sales = ctx("sales"); // branch 2
      await as(tx, sales);
      out.otherBranch = await listSessionGuests(tx, sales, scope);
      const p = await previewSessionChange(tx, sales, { action: "cancel", id: c.sessions[0].id }, NOW);
      out.otherBranchPreview = p.ok ? "ok" : p.error.code;
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = await previewSessionChange(tx, ctx(role), { action: "cancel", id: c.sessions[0].id }, NOW).then(
          () => "ok",
          (e) => (e instanceof ForbiddenError ? "403" : String(e)),
        );
      }
      return out;
    });
    expect(r).toEqual({ otherTenant: [], forgedTenant: [], otherBranch: [], otherBranchPreview: "not_found", hr: "403", accountant: "403", teacher: "403" });
  });
});

// ===== Item 1: the sales follow-up (owner decision of 2026-12-25, row 412) =======================
describe("a trial released by the center puts its lead on today's follow-up list (row 412)", () => {
  const SETTING = "leads.trial_cancelled_follow_up";
  /** The seed's salesperson (branch 2), here also working at branch 1 (see bookedLead). */
  const salesB1: StaffContext = { ...ctx("sales"), branchIds: [B1] };
  type LeadState = { stage: string; assigned: string | null; due: "today" | "none" | string; version: number; stageEvents: number };
  const leadState = async (tx: Tx, studentId: string): Promise<LeadState> => {
    await as(tx, owner);
    return one<LeadState>(
      tx,
      sql`select l.stage, l.assigned_user_id::text as assigned, l.version::int,
                 case when l.next_follow_up_date is null then 'none'
                      when l.next_follow_up_date = (now() at time zone 'Asia/Ho_Chi_Minh')::date then 'today'
                      else (l.next_follow_up_date - (now() at time zone 'Asia/Ho_Chi_Minh')::date)::text end as due,
                 (select count(*)::int from lead_stage_event e where e.student_id = l.student_id and e.kind = 'stage') as "stageEvents"
            from lead l where l.student_id = ${studentId}`,
    );
  };
  const setDue = async (tx: Tx, studentId: string, days: number) => {
    await as(tx, owner);
    await tx.execute(sql`update lead set next_follow_up_date = (now() at time zone 'Asia/Ho_Chi_Minh')::date + ${days}::int where student_id = ${studentId}`);
  };
  /** A lead with a salesperson, in stage `trial`, as after a real booking. */
  const bookedLead = async (tx: Tx, c: Made, session = c.sessions[0]) => {
    const g = await trialGuest(tx, c, session);
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${salesB1.userId}, ${B1}) on conflict do nothing`);
    await tx.execute(sql`select app_lead_assign(${g.studentId}::uuid, ${salesB1.userId}::uuid, null)`);
    await tx.execute(sql`select app_lead_move(${g.studentId}::uuid, 'trial', null, null)`);
    return g;
  };
  const cancel = async (tx: Tx, s: { id: string; version: number }, by: StaffContext = bm) => {
    await as(tx, by);
    return cancelSession(deps(tx), by, { id: s.id, version: s.version, reasonCode: "teacher_unavailable", addReplacement: false });
  };
  const moveTo = async (tx: Tx, s: { id: string; version: number }, day: string, from = "18:00", to = "19:30") => {
    await as(tx, bm);
    return ok(await moveSession(deps(tx), bm, { id: s.id, version: s.version, startsAt: at(day, from), endsAt: at(day, to), roomId: R1.id, teacherId: T1.id }));
  };
  const tasksOf = (tx: Tx, studentId: string) => rows(tx, sql`select 1 from follow_up_task where student_id = ${studentId}`);
  const dueDatesOf = async (tx: Tx, c: Made) => {
    await as(tx, owner);
    return (await rows<{ on: string | null }>(tx, sql`select data->>'dueOn' as on from audit_log where action = 'trial.cancelled' and data->>'classId' = ${c.id}`)).map((r) => r.on);
  };

  it.each(["cancel", "move"] as const)("%s to another day: due today for the lead's salesperson; stage and history unchanged; no message", async (kind) => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const g = await bookedLead(tx, c);
      const before = await leadState(tx, g.studentId);
      if (kind === "cancel") ok(await cancel(tx, c.sessions[0]));
      else await moveTo(tx, c.sessions[0], "2030-03-05");
      const after = await leadState(tx, g.studentId);
      const messages = await rows(tx, sql`select 1 from message where student_id = ${g.studentId}`);
      return { before, after, messages, tasks: await tasksOf(tx, g.studentId), audit: await dueDatesOf(tx, c) };
    });
    expect(r.before).toMatchObject({ stage: "trial", assigned: salesB1.userId, due: "none", stageEvents: 1 });
    expect(r.after).toEqual({ ...r.before, due: "today", version: r.before.version + 1 });
    expect(r.messages).toEqual([]);
    expect(r.tasks).toEqual([]); // the lead's own date, never a second record
    expect(r.audit).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)]);
  });

  it("a same-day change, or another lesson left that day, sets nothing", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const g = await bookedLead(tx, c);
      await moveTo(tx, c.sessions[0], "2030-03-04", "08:00", "09:30");
      const sameDay = await leadState(tx, g.studentId);
      const twice = await makeClass(tx, { slots: TWICE_MONDAY, startDate: "2030-03-11", teacherId: T2.id, roomId: R2.id });
      const kept = await bookedLead(tx, twice);
      ok(await cancel(tx, twice.sessions[0]));
      const first = await leadState(tx, kept.studentId);
      ok(await cancel(tx, twice.sessions[1]));
      return { sameDay, first, last: await leadState(tx, kept.studentId) };
    });
    expect(r.sameDay.due).toBe("none");
    expect(r.first.due).toBe("none");
    expect(r.last.due).toBe("today");
  });

  it("no duplicate: a repeated cancel or a later move does not bring back a follow-up sales already handled", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const g = await bookedLead(tx, c);
      const [s] = c.sessions;
      await moveTo(tx, s, "2030-03-05");
      const first = await leadState(tx, g.studentId);
      await setDue(tx, g.studentId, 10); // sales called and set the next contact
      const { version } = await one<{ version: number }>(tx, sql`select version::int from class_session where id = ${s.id}`);
      ok(await cancel(tx, { id: s.id, version }));
      const again = await cancel(tx, { id: s.id, version: version + 1 });
      return { first, again: again.ok, last: await leadState(tx, g.studentId), audit: await dueDatesOf(tx, c) };
    });
    expect(r.first.due).toBe("today");
    expect(r.again).toBe(false);
    expect(r.last.due).toBe("10");
    expect(r.audit).toHaveLength(1);
  });

  it("an earlier date stays, a later one comes forward, closed leads are left alone", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const [overdue, later, lost] = [await bookedLead(tx, c), await bookedLead(tx, c), await bookedLead(tx, c)];
      await setDue(tx, overdue.studentId, -3);
      await setDue(tx, later.studentId, 20);
      await tx.execute(sql`select app_lead_move(${lost.studentId}::uuid, 'lost', 'price', null)`);
      ok(await cancel(tx, c.sessions[0]));
      const out = [];
      for (const g of [overdue, later, lost]) out.push((await leadState(tx, g.studentId)).due);
      return { out, audit: (await dueDatesOf(tx, c)).filter(Boolean).length };
    });
    expect(r).toEqual({ out: ["-3", "today", "none"], audit: 1 });
  });

  it("two trials of one lead released by one save (new timetable): one follow-up", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const g = await bookedLead(tx, c);
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        values (${A.id}, ${B1}, ${c.id}, null, ${g.studentId}, '2030-03-06', '2030-03-06', 'trial')`);
      const before = await leadState(tx, g.studentId);
      const saved = await save(tx, c, { slots: [{ weekday: 2, startTime: "17:00", endTime: "18:30" }] });
      return { before, released: saved.guests.length, after: await leadState(tx, g.studentId) };
    });
    expect(r.released).toBe(2);
    expect(r.after).toEqual({ ...r.before, due: "today", version: r.before.version + 1 });
  });

  it("a closure re-plan sets it too; the center can switch it off", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const g = await bookedLead(tx, c);
      const off = await bookedLead(tx, c, c.sessions[1]);
      const h = await one<{ id: string }>(tx, sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, ${B1}, 'Nghỉ mẫu', '2030-03-04', '2030-03-04') returning id::text`);
      const preview = ok(await previewClosureReplan(tx, owner, { holidayId: h.id }, NOW));
      ok(await confirmClosureReplan(deps(tx), owner, { holidayId: h.id, version: preview.holidayVersion, sessionIds: preview.classes.flatMap((x) => x.sessions.map((s) => s.id)) }));
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${SETTING}, 'false'::jsonb)`);
      const [, second] = c.sessions;
      const released = ok(await cancel(tx, second)).guests;
      return { on: await leadState(tx, g.studentId), released: guestKeys(released), offId: off.studentId, off: await leadState(tx, off.studentId) };
    });
    expect(r.on.due).toBe("today");
    expect(r.released).toEqual([["trial", "released", r.offId]]);
    expect(r.off).toMatchObject({ due: "none", stage: "trial" });
  });

  it("tenant and role: sales of the branch may cause it; another center, branch or role changes no lead", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const g = await bookedLead(tx, c);
      const direct: Record<string, number> = {};
      const others: [string, StaffContext][] = [
        ["otherCenter", ctx("owner", B)],
        ["otherBranch", { ...salesB1, branchIds: [B2] }],
        ["hr", ctx("hr")],
        ["teacher", ctx("teacher")],
      ];
      for (const [name, who] of others) {
        await as(tx, who);
        direct[name] = (await onTrialsReleased(tx, who, [g.studentId])).size;
        if (name === "otherCenter") direct.forgedTenant = (await onTrialsReleased(tx, owner, [g.studentId])).size;
      }
      const untouched = await leadState(tx, g.studentId);
      const refusedCancel = await cancel(tx, c.sessions[0], ctx("hr")).then(() => "ok", (e) => (e instanceof ForbiddenError ? "403" : String(e)));
      ok(await cancel(tx, c.sessions[0], salesB1));
      return { direct, untouched, refusedCancel, after: await leadState(tx, g.studentId) };
    });
    expect(r.direct).toEqual({ otherCenter: 0, forgedTenant: 0, otherBranch: 0, hr: 0, teacher: 0 });
    expect(r.untouched.due).toBe("none");
    expect(r.refusedCancel).toBe("403");
    expect(r.after).toMatchObject({ due: "today", stage: "trial", assigned: salesB1.userId });
  });
});

// ===== Item 7 ====================================================================================
describe("telling the families about a class save (item 7)", () => {
  it.each([
    ["room", { roomId: R2.id }, "class_room", "đổi phòng học từ buổi này", at("2030-03-04", "18:00")],
    ["teacher", { teacherId: T2.id }, "class_teacher", "đổi giáo viên từ buổi này", at("2030-03-04", "18:00")],
    ["timetable", { slots: [{ weekday: 2, startTime: "17:00", endTime: "18:30" }] }, "class_schedule", "theo lịch học hằng tuần mới", at("2030-03-05", "17:00")],
    ["start date", { startDate: "2030-03-11" }, "class_start", "theo ngày khai giảng mới", at("2030-03-11", "18:00")],
    ["room and teacher", { roomId: R2.id, teacherId: T2.id }, "class_several", "đổi thông tin lớp từ buổi này", at("2030-03-04", "18:00")],
  ])("%s, ticked: one log row without a session, one message per enrolled student, naming the first lesson", async (_what, over, kind, text, first) => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const [s1, s2] = [await enrolled(tx, c), await enrolled(tx, c)];
      await trialGuest(tx, c);
      const left = await enrolled(tx, c, "granted", "2026-12-01");
      const saved = await save(tx, c, { ...over, notifyFamilies: true });
      const log = await classRows(tx, c.id);
      const early = await runJob(tx, 5);
      await runJob(tx);
      const messages = await noticeMessages(tx, c.id);
      const values = await rendered(tx, messages[0].id);
      await runJob(tx, 12);
      return { id: c.id, students: [s1.studentId, s2.studentId], left: left.studentId, saved, log, early, messages, values, again: (await noticeMessages(tx, c.id)).length };
    });
    expect(r.saved.familiesNotified).toBe(true);
    expect(r.log).toEqual([{ id: expect.any(String), class_session_id: null, notify_families: true, notify_student_count: 2, changed_by: bm.userId }]);
    expect(r.early.messages).toBe(0); // the combining window is still open
    expect(r.messages.map((m) => m.student_id).sort()).toEqual([...r.students].sort());
    expect(r.messages.every((m) => m.class_id === r.id)).toBe(true);
    expect(r.values).toMatchObject({ related_ok: true, cancelled: false, change_kind: kind, change_count: 1, class_name: "Lớp Khách Một Ngày (Mẫu)" });
    expect(new Date(r.values.session_starts_at!).toISOString()).toBe(first);
    expect(phrase(r.values)).toMatchObject({ thay_doi: text });
    expect([...text].length).toBeLessThanOrEqual(30);
    expect(r.again).toBe(2);
  });

  it("not ticked, or the flag left out: logged as not notified, nothing is sent", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await enrolled(tx, c);
      const off = await save(tx, c, { roomId: R2.id, notifyFamilies: false });
      const absent = await save(tx, c, { roomId: R2.id, teacherId: T2.id });
      await runJob(tx);
      await as(tx, owner);
      const audits = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'class.updated' and entity_id = ${c.id} order by id`);
      return { off, absent, log: await classRows(tx, c.id), messages: await noticeMessages(tx, c.id), audits };
    });
    expect(r.off.familiesNotified).toBe(false);
    expect(r.absent.familiesNotified).toBe(false);
    expect(r.log.map((l) => [l.notify_families, l.notify_student_count])).toEqual([[false, null], [false, null]]);
    expect(r.messages).toEqual([]);
    expect(r.audits.map((a) => [a.data.changeId, a.data.familiesNotified])).toEqual(r.log.map((l) => [l.id, false]));
  });

  it("a name change logs nothing, ticked or not", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const saved = await save(tx, c, { name: "Lớp Tên Mới (Mẫu)", notifyFamilies: true });
      return { saved, log: await classRows(tx, c.id) };
    });
    expect(r.saved.familiesNotified).toBeNull();
    expect(r.log).toEqual([]);
  });

  it("undone before it was sent, ticked or not: no message, or the filed one is cancelled", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await enrolled(tx, c);
      await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      await runJob(tx);
      const [m] = await noticeMessages(tx, c.id);
      const due = await rendered(tx, m.id);
      await save(tx, c, { roomId: R1.id, notifyFamilies: false });
      await as(tx, system);
      return { due, undone: await rendered(tx, m.id) };
    });
    expect(r.due.cancelled).toBe(false);
    expect(r.undone.cancelled).toBe(true);
  });

  it("a part staff chose not to announce stays out of a later message", async () => {
    const v = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await enrolled(tx, c);
      await save(tx, c, { teacherId: T2.id }); // call the families first
      await save(tx, c, { teacherId: T2.id, roomId: R2.id, notifyFamilies: true });
      await runJob(tx);
      const [m] = await noticeMessages(tx, c.id);
      return rendered(tx, m.id);
    });
    expect(v.change_kind).toBe("class_room");
  });

  it("a later save carries an unsent earlier one: one message, not two", async () => {
    const r = await rolledBack(
      owner,
      async (tx) => {
        const c = await makeClass(tx);
        await enrolled(tx, c);
        await save(tx, c, { roomId: R2.id, notifyFamilies: true });
        const [first] = await classRows(tx, c.id);
        await tx.execute(sql`update schedule_change set changed_at = now() - interval '1 hour' where id = ${first.id}`);
        await runJob(tx);
        await save(tx, c, { roomId: R2.id, teacherId: T2.id, notifyFamilies: true });
        await runJob(tx);
        const messages = await noticeMessages(tx, c.id);
        const values = [];
        for (const m of messages) values.push(await rendered(tx, m.id));
        return { values };
      },
      own.db,
    );
    expect(r.values.map((v) => v.cancelled)).toEqual([true, false]);
    expect(r.values[1].change_kind).toBe("class_several");
  });

  it("a session change and a class save by one person in one window never mix", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await enrolled(tx, c);
      const s = c.sessions[1];
      await as(tx, bm);
      ok(await cancelSession(deps(tx), bm, { id: s.id, version: s.version, reasonCode: "other", addReplacement: false }));
      await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      await runJob(tx);
      return rows<{ class_id: string | null; kinds: string[] }>(
        tx,
        sql`select n.class_id::text, array_agg(sc.kind order by sc.kind) as kinds from schedule_notice n
              join schedule_notice_change l on l.notice_id = n.id join schedule_change sc on sc.id = l.schedule_change_id
             where sc.class_id = ${c.id} group by n.id, n.class_id order by n.class_id nulls first`,
      );
    });
    expect(r).toEqual([
      { class_id: null, kinds: ["cancelled"] },
      { class_id: expect.any(String), kinds: ["class_update"] },
    ]);
  });

  it("consent: counts only families who agreed; the worker reads the others as not agreed", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const yes = await enrolled(tx, c, "granted");
      const no = await enrolled(tx, c, "withdrawn");
      const never = await enrolled(tx, c, null);
      await as(tx, bm);
      const rest = previewOf(await editOf(tx, c, { roomId: R2.id }));
      const preview = ok<ClassClashPreview>(await previewClassClashes(tx, bm, rest, NOW));
      await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      const [log] = await classRows(tx, c.id);
      await runJob(tx);
      const facts: Record<string, string | null> = {};
      for (const m of await noticeMessages(tx, c.id)) {
        facts[m.student_id] = (await one<{ messages_consent: string | null }>(tx, sql`select messages_consent from app_message_recipient(${m.id}::uuid)`)).messages_consent;
      }
      return { yes: yes.studentId, no: no.studentId, never: never.studentId, notice: preview.notice, count: log.notify_student_count, facts };
    });
    expect(r.notice).toEqual({ changes: ["roomId"], available: true, blocked: null, defaultOn: true, studentCount: 3, consentedCount: 1 });
    expect(r.count).toBe(1);
    expect(r.facts[r.yes]).toBe("granted");
    expect(r.facts[r.no]).not.toBe("granted");
    expect(r.facts[r.never]).not.toBe("granted");
  });

  it("the box's default follows the center's settings: room and timetable on, teacher off, a mix off", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const base = previewOf(await editOf(tx, c));
      const on = async (over: Record<string, unknown>) => {
        await as(tx, bm);
        return ok<ClassClashPreview>(await previewClassClashes(tx, bm, { ...base, ...over }, NOW)).notice!.defaultOn;
      };
      const before = [await on({ roomId: R2.id }), await on({ slots: [MON_WED[0]] }), await on({ startDate: "2030-03-11" }), await on({ teacherId: T2.id }), await on({ teacherId: T2.id, roomId: R2.id }), await on({})];
      await as(tx, owner);
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'messaging.class_notice_teacher', 'true'::jsonb), (${A.id}, 'messaging.class_notice_room', 'false'::jsonb)`);
      return { before, after: [await on({ roomId: R2.id }), await on({ teacherId: T2.id })] };
    });
    expect(r.before).toEqual([true, true, true, false, false, false]);
    expect(r.after).toEqual([false, true]);
  });

  it("no message can go out (feature off, type switched off, no lesson yet): the box is blocked and a tick is recorded as not notified", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const rest = previewOf(await editOf(tx, c, { roomId: R2.id }));
      flag.on = false;
      const off = ok<ClassClashPreview>(await previewClassClashes(tx, bm, rest, NOW)).notice;
      const saved = await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      flag.on = true;
      await as(tx, owner);
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by) values (${A.id}, 'schedule_change', false, ${owner.userId})
        on conflict (tenant_id, message_type) do update set enabled = false, updated_by = excluded.updated_by, version = message_setting.version + 1`);
      const switchedOff = await save(tx, c, { roomId: R1.id, notifyFamilies: true });
      await as(tx, owner);
      await tx.execute(sql`update message_setting set enabled = true, updated_by = ${owner.userId}, version = version + 1 where message_type = 'schedule_change'`);
      const planned = await makeClass(tx, { scheduleLater: true });
      delete (planned.input as Record<string, unknown>).scheduleLater;
      const later = await save(tx, planned, { roomId: R2.id, notifyFamilies: true });
      return { off, saved, switchedOff, later, log: await classRows(tx, planned.id) };
    }).finally(() => {
      flag.on = true;
    });
    expect(r.off).toMatchObject({ available: false, blocked: "messages_off", defaultOn: false });
    for (const s of [r.saved, r.switchedOff, r.later]) expect(s.familiesNotified).toBe(false);
    expect(r.log).toHaveLength(1);
  });

  it("an open class with only past sessions: the box is blocked (no lesson to come) and a tick is recorded as not notified", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await enrolled(tx, c);
      await as(tx, owner);
      await tx.execute(sql`update class_session set starts_at = now() - interval '30 days' + sequence_no * interval '1 day', ends_at = now() - interval '30 days' + sequence_no * interval '1 day' + interval '90 minutes', room_id = null, teacher_id = null where class_id = ${c.id}`);
      const preview = ok<ClassClashPreview>(await previewClassClashes(tx, bm, previewOf(await editOf(tx, c, { roomId: R2.id })), new Date())).notice;
      const saved = await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      return { preview, saved, log: await classRows(tx, c.id) };
    });
    expect(r.preview).toMatchObject({ available: false, blocked: "no_lessons", defaultOn: false });
    expect(r.saved.familiesNotified).toBe(false);
    expect(r.log.map((l) => l.notify_families)).toEqual([false]);
  });

  it("once a session is taught, the timetable is locked (nothing logged) and a room change can still be told", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await enrolled(tx, c);
      await as(tx, owner);
      await tx.execute(sql`update class_session set starts_at = now() - interval '2 days', ends_at = now() - interval '2 days' + interval '90 minutes', room_id = null, teacher_id = null where id = ${c.sessions[0].id}`);
      await tx.execute(sql`update class_session set status = 'taught' where id = ${c.sessions[0].id}`);
      const locked = await updateClass({ tx }, owner, await editOf(tx, c, { startDate: "2030-03-11", notifyFamilies: true }));
      const none = await classRows(tx, c.id);
      const room = await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      return { locked: locked.ok ? "ok" : locked.error.code, none, room };
    });
    expect(r).toMatchObject({ locked: "classes.schedule_locked", none: [], room: { familiesNotified: true } });
  });

  it("the history shows before and after with names, who, and notified or not; portal marks skip the row", async () => {
    const portal = A.records.portalAccount;
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const child = portal.studentIds[0];
      const e = A.records.enrolments.find((x) => x.studentId === child)!;
      await as(tx, owner);
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        values (${A.id}, ${e.branchId}, ${c.id}, ${e.id}, ${child}, '2030-03-04', '2030-03-04', 'makeup')`);
      await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      await save(tx, c, { roomId: R2.id, teacherId: T2.id });
      const history = await getClassChangeHistory(tx, bm, c.id, B1);
      await as(tx, anonymousContext(A.id));
      const marks = await rows(tx, sql`select 1 from app_portal_session_changes(${portal.id}::uuid, ${child}::uuid, array[${c.sessions[0].id}]::uuid[])`);
      return { history, marks };
    });
    expect(r.marks).toEqual([]);
    expect(r.history).toHaveLength(2);
    expect(r.history[0]).toMatchObject({
      kind: "class_update", classSessionId: null, previous: null, next: null, changedBy: bm.userId, changedByName: expect.any(String),
      classUpdate: { fields: ["teacherId"], notified: false, studentCount: null, previous: { teacherName: T1.fullName }, next: { teacherName: T2.fullName } },
    });
    expect(r.history[1].classUpdate).toMatchObject({ fields: ["roomId"], notified: true, previous: { roomName: R1.name, slots: MON_WED, startDate: "2030-03-04" }, next: { roomName: R2.name } });
  });

  it("the log cannot claim a class change that did not happen, name a session, or be written by others", async () => {
    const r = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      const pattern = JSON.stringify(MON_WED);
      const insert = (o: { classId?: string; branchId?: string; session?: string | null; room?: string; prevRoom?: string; pattern?: string; notify?: string; count?: string; kind?: string }) =>
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_room_id, previous_teacher_id, room_id, teacher_id,
              previous_start_date, start_date, previous_pattern, pattern, notify_families, notify_student_count)
            values (${A.id}, ${o.branchId ?? B1}, ${o.classId ?? c.id}, ${o.session ?? null}::uuid, ${o.kind ?? "class_update"}, ${o.prevRoom ?? R2.id}, ${T1.id}, ${o.room ?? R1.id}, ${T1.id},
              '2030-03-04', '2030-03-04', ${pattern}::jsonb, ${o.pattern ?? pattern}::jsonb, ${o.notify ?? "true"}::boolean, ${o.count ?? null}::int)`;
      const out: Record<string, string> = {};
      out.good = await refused(tx, insert({}));
      out.wrongRoom = await refused(tx, insert({ room: R2.id, prevRoom: R1.id }));
      out.wrongPattern = await refused(tx, insert({ pattern: "[]" }));
      out.nothingChanged = await refused(tx, insert({ prevRoom: R1.id }));
      out.namesSession = await refused(tx, insert({ session: c.sessions[0].id }));
      out.countWithoutNotice = await refused(tx, insert({ notify: "false", count: "3" }));
      out.otherKind = await refused(tx, insert({ kind: "added" }));
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = await refused(tx, insert({}));
      }
      await as(tx, ctx("sales")); // branch 2
      out.otherBranch = await refused(tx, insert({}));
      out.wrongBranch = await refused(tx, insert({ branchId: B2 }));
      await as(tx, ctx("owner", B));
      out.otherTenant = await refused(tx, insert({}));
      await as(tx, owner);
      const [{ helper }] = await rows<{ helper: boolean }>(tx, sql`select has_function_privilege('iem_app', 'app_schedule_notice_class_item(uuid, uuid, timestamptz)', 'execute') as helper`);
      return { out, helper };
    });
    expect(r.out).toMatchObject({
      good: "accepted",
      wrongRoom: "schedule_change_class_check",
      wrongPattern: "schedule_change_class_check",
      nothingChanged: "schedule_change_class_update_check",
      namesSession: "schedule_change_shape_check",
      countWithoutNotice: "schedule_change_class_update_check",
      hr: "42501",
      accountant: "42501",
      teacher: "42501",
      otherBranch: "42501",
      otherTenant: "42501",
    });
    expect(r.out.otherKind).not.toBe("accepted");
    expect(r.out.wrongBranch).not.toBe("accepted");
    expect(r.helper).toBe(false);
  });

  it("another center's job never gathers the class save", async () => {
    const n = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      await enrolled(tx, c);
      await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      await as(tx, { ...system, tenantId: B.id, branchIds: B.branches.map((b) => b.id) });
      await tx.execute(sql`select * from app_schedule_notice_collect(now() + interval '11 minutes')`);
      await as(tx, system);
      return (await rows(tx, sql`select 1 from schedule_notice where class_id = ${c.id}`)).length;
    });
    expect(n).toBe(0);
  });
});

// ===== Both parents ==============================================================================
describe("two guardians of one student (found while building #399)", () => {
  it.each(["class", "session"] as const)("a %s notice sent to one guardian still goes to the other", async (scope) => {
    const v = await rolledBack(owner, async (tx) => {
      const c = await makeClass(tx);
      if (scope === "session") {
        await as(tx, owner);
        await tx.execute(sql`update class_session set starts_at = date_trunc('hour', now()) + interval '3 days', ends_at = date_trunc('hour', now()) + interval '3 days 90 minutes', room_id = null, teacher_id = null where id = ${c.sessions[0].id}`);
      }
      const { studentId } = await enrolled(tx, c);
      const guardians = A.records.guardians.slice(0, 2).map((g) => g.id);
      for (const g of guardians) await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${studentId}, ${g}, 'mother')`);
      if (scope === "class") await save(tx, c, { roomId: R2.id, notifyFamilies: true });
      else {
        await as(tx, bm);
        ok(await cancelSession({ tx }, bm, { id: c.sessions[0].id, version: 1, reasonCode: "other", addReplacement: false }));
      }
      await runJob(tx);
      const [m] = await rows<{ related_id: string }>(tx, sql`select related_id::text from message where student_id = ${studentId} and message_type = 'schedule_change'`);
      const ids: string[] = [];
      for (const g of guardians) {
        const r = await one<{ id: string }>(
          tx,
          sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
              values (${A.id}, ${B1}, 'schedule_change', 'guardian', ${studentId}, ${g}, 'schedule_notice', ${m.related_id}) returning id::text`,
        );
        ids.push(r.id);
      }
      await tx.execute(sql`update message set status = 'sending', attempts = 1, channel = 'fake', last_attempt_at = now(), rendered_text = 'x' where id = ${ids[0]}`);
      return rendered(tx, ids[1]);
    });
    expect(v).toMatchObject({ related_ok: true, cancelled: false, change_kind: scope === "class" ? "class_room" : "cancelled" });
  });
});

// ===== Rollback ==================================================================================
describe("rollback of 0168 (drizzle/down/0168_class_notice_and_trial_release.sql)", () => {
  it("refuses while a class save is logged; cleared, it goes down and comes back; chained newest first", async () => {
    expect(ROLLBACK_0168).toBe(`${ROLLBACK_0169}\n${CLEAR_0168}\n${DOWN_0168}`);
    expect(ROLLBACK_0167).toBe(`${ROLLBACK_0168}\n${DOWN_0167}`);
    expect(REAPPLY_0167).toBe(`${UP_0167}\n${REAPPLY_0168}`);
    expect(ROLLBACK_0165).toBe(`${ROLLBACK_0167}\n${DOWN_0165}`);
    expect(REAPPLY_0165).toBe(`${UP_0165}\n${REAPPLY_0167}`);
    expect(ROLLBACK_0164).toBe(`${ROLLBACK_0165}\n${DOWN_0164}`);
    const r = await rolledBack(
      owner,
      async (tx) => {
        const c = await makeClass(tx);
        await enrolled(tx, c);
        await save(tx, c, { roomId: R2.id, notifyFamilies: true });
        await runJob(tx);
        const state = () =>
          one<{ cols: number; fns: number; triggers: number; forced: boolean }>(
            tx,
            sql`select (select count(*)::int from information_schema.columns where (table_name, column_name) in (('schedule_change', 'pattern'), ('schedule_change', 'notify_families'), ('schedule_notice', 'class_id'))) as cols,
                       (select count(*)::int from pg_proc where proname in ('app_schedule_notice_class_item', 'app_class_pattern_json', 'class_session_trial_release')) as fns,
                       (select count(*)::int from pg_trigger where tgname like 'class_session_trial_release%') as triggers,
                       (select bool_and(relrowsecurity and relforcerowsecurity) from pg_class where relname in ('schedule_change', 'schedule_notice', 'message')) as forced`,
          );
        const refusal = await tx
          .transaction(async (sp) => void (await sp.execute(sql.raw(DOWN_0168))))
          .then(() => "accepted", (e: { cause?: { message: string } }) => e.cause?.message ?? String(e));
        await tx.execute(sql.raw(ROLLBACK_0168));
        const down = await state();
        await tx.execute(sql.raw(REAPPLY_0168));
        return { refusal, down, up: await state() };
      },
      own.db,
    );
    expect(r.refusal).toMatch(/class_update rows/);
    expect(r.down).toEqual({ cols: 0, fns: 0, triggers: 0, forced: true });
    expect(r.up).toEqual({ cols: 3, fns: 3, triggers: 2, forced: true });
  });
});
