// Schedule change messages (issue #139, migration 0133; spec 03 "Schedule change alerts"; defaults
// rows 60 and 269-274; ADR 0011 §3f): app_schedule_notice_collect (the job's entry point: one
// notice per staff member, branch and window, the students to message), the items rule
// (app_schedule_notice_student_items through the worker's reads: combined changes, horizon, undo,
// roster and pauses, told and carried notices), app_message_obsolete / render_values /
// app_schedule_notice_message_items for schedule_change, app_portal_session_changes (portal marks),
// the tables' row security and the rollback. Runs as the APP role inside rolled-back transactions;
// the window test (back-dated changes) and the rollback run as the owner role.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getMessage } from "@/features/message-log/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { CLEAR_0133, DOWN_0133, REAPPLY_0133, ROLLBACK_0133, UP_0133 } from "./rollback-0133";
import { REAPPLY_0135, ROLLBACK_0135 } from "./rollback-0135";
import { DOWN_0136, UP_0136 } from "./rollback-0136";
import { REAPPLY_0121, ROLLBACK_0121 } from "./rollback-0121";
import { REAPPLY_0122, ROLLBACK_0122 } from "./rollback-0122";
import { DOWN_0124, REAPPLY_0124, ROLLBACK_0124, UP_0124 } from "./rollback-0124";
import { CLEAR_0125, DOWN_0125, REAPPLY_0125, ROLLBACK_0125, UP_0125 } from "./rollback-0125";
import { DOWN_0129, REAPPLY_0129, ROLLBACK_0129, UP_0129 } from "./rollback-0129";
import { DOWN_0130, REAPPLY_0130, ROLLBACK_0130, UP_0130 } from "./rollback-0130";
import { CLEAR_0132, DOWN_0132, REAPPLY_0132, ROLLBACK_0132, UP_0132 } from "./rollback-0132";
import { DOWN_0162, REAPPLY_0162, ROLLBACK_0162, UP_0162 } from "./rollback-0162";
import { REAPPLY_0163, ROLLBACK_0163 } from "./rollback-0163";
import { keepClassSessionsAhead } from "./session-time";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, one student
const C3 = sc.classes.find((c) => c.code === "LT-T")!; // branch 2, three places (one left in November)
const [, T2] = sc.teachers; // T2 teaches at branch 1 only
const ROOM_102 = sc.classes.find((c) => c.code === "GT-B1")!.roomId; // branch 1, not TN1-A's room
const placesOf = (classId: string) => sc.classEnrolments.filter((ce) => ce.classId === classId);
const S1 = placesOf(C1.id)[0]; // TN1-A's student
const [S3a, S3b] = placesOf(C3.id).filter((ce) => ce.leftOn === null); // LT-T, still on the roster
const S3left = placesOf(C3.id).find((ce) => ce.leftOn !== null)!; // LT-T, left in November
const portal = A.records.portalAccount;
const child = portal.studentIds[0];
const childEnrolment = A.records.enrolments.find((e) => e.studentId === child)!; // TN1-A's course at branch 1

const seeded = (role: StaffRole, t = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (t = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });

let app: { db: Db; close: () => Promise<void> };
let own: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  own = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await own?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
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
type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; message: string };
async function fails(tx: Tx, q: Q): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string };
    return { code: c.code, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

type Sess = { id: string; class_id: string; branch_id: string; starts_at: string; ends_at: string; room_id: string | null; teacher_id: string | null };
/** The class's scheduled sessions starting after `fromDays` days, by start (the seed's sessions run into 2027). */
async function upcoming(tx: Tx, classId: string, fromDays = 1): Promise<Sess[]> {
  await keepClassSessionsAhead(tx, classId, fromDays); // the seed's sessions run out as the calendar moves on
  return rows<Sess>(
    tx,
    sql`select id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text
          from class_session where class_id = ${classId} and status = 'scheduled'
           and starts_at > now() + make_interval(days => ${fromDays}::int)
         order by starts_at`,
  );
}
/** Moves the session by `hours` (same room and teacher unless given) and logs it; returns the change id. */
async function move(tx: Tx, s: Sess, hours: number, roomId: string | null = s.room_id): Promise<string> {
  const [m] = await rows<{ starts_at: string; ends_at: string; prev_start: string; prev_end: string; prev_room: string | null; teacher_id: string | null }>(
    tx,
    sql`with prev as (select starts_at, ends_at, room_id from class_session where id = ${s.id})
        update class_session cs set status = 'moved', starts_at = cs.starts_at + make_interval(hours => ${hours}::int),
               ends_at = cs.ends_at + make_interval(hours => ${hours}::int), room_id = ${roomId}::uuid, version = version + 1
          from prev where cs.id = ${s.id}
        returning cs.starts_at::text, cs.ends_at::text, prev.starts_at::text as prev_start, prev.ends_at::text as prev_end,
                  prev.room_id::text as prev_room, cs.teacher_id::text`,
  );
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
          previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id,
          starts_at, ends_at, room_id, teacher_id)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'moved',
          ${m.prev_start}::timestamptz, ${m.prev_end}::timestamptz, ${m.prev_room}::uuid, ${m.teacher_id}::uuid,
          ${m.starts_at}::timestamptz, ${m.ends_at}::timestamptz, ${roomId}::uuid, ${m.teacher_id}::uuid)
        returning id::text`,
  );
  return r.id;
}
async function cancel(tx: Tx, s: Sess): Promise<string> {
  await tx.execute(sql`update class_session set status = 'cancelled', version = version + 1 where id = ${s.id}`);
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
          previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, reason_code)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'cancelled',
          ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid, 'center_closed')
        returning id::text`,
  );
  return r.id;
}
/** An added session at the given times (the class's room and teacher unless given), logged as `kind`. */
async function add(tx: Tx, like: Sess, startsAt: string, endsAt: string, kind: "added" | "replacement" = "added", replaces: string | null = null, other: { roomId?: string; teacherId?: string } = {}) {
  const [n] = await rows<Sess>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
        select ${A.id}, ${like.branch_id}, ${like.class_id}, max(sequence_no) + 1, ${startsAt}::timestamptz, ${endsAt}::timestamptz,
               ${other.roomId ?? like.room_id}::uuid, ${other.teacherId ?? like.teacher_id}::uuid
          from class_session where class_id = ${like.class_id}
        returning id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text`,
  );
  await tx.execute(
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id, replaces_change_id)
        values (${A.id}, ${n.branch_id}, ${n.class_id}, ${n.id}, ${kind}, ${n.starts_at}::timestamptz, ${n.ends_at}::timestamptz,
                ${n.room_id}::uuid, ${n.teacher_id}::uuid, ${replaces}::uuid)`,
  );
  return n;
}
/** Assigns (or removes, null) a substitute and logs it. */
async function substitute(tx: Tx, s: Sess, teacherId: string | null) {
  const [prev] = await rows<{ sub: string | null }>(tx, sql`select substitute_teacher_id::text as sub from class_session where id = ${s.id}`);
  await tx.execute(sql`update class_session set substitute_teacher_id = ${teacherId}::uuid, version = version + 1 where id = ${s.id}`);
  await tx.execute(
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id, previous_teacher_id)
        select ${A.id}, branch_id, class_id, id, 'substitute', starts_at, ends_at, room_id, ${teacherId}::uuid, ${prev.sub}::uuid
          from class_session where id = ${s.id}`,
  );
}

/**
 * Back-dates a change (owner role only: the log is append-only for the app). Changes of one
 * transaction share now(); tests that change one session twice need them apart, as two saves are.
 */
async function backdate(tx: Tx, changeId: string, minutes: number) {
  await tx.execute(sql`update schedule_change set changed_at = now() - make_interval(mins => ${minutes}::int) where id = ${changeId}`);
}
const current = async (tx: Tx, id: string) =>
  (await rows<Sess>(tx, sql`select id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text from class_session where id = ${id}`))[0];

type Collected = { notice_id: string; branch_id: string; student_id: string };
/** The job's call as the system actor, `minutes` after now (the changes of this transaction are stamped now()). */
async function collect(tx: Tx, minutes = 11, t = A): Promise<Collected[]> {
  await as(tx, system(t));
  return rows<Collected>(
    tx,
    sql`select notice_id::text, branch_id::text, student_id::text from app_schedule_notice_collect(now() + make_interval(mins => ${minutes}::int))`,
  );
}
/** The notice a change went into (system actor). */
async function noticeOf(tx: Tx, changeId: string): Promise<string | null> {
  const [r] = await rows<{ notice_id: string }>(tx, sql`select notice_id::text from schedule_notice_change where schedule_change_id = ${changeId}`);
  return r?.notice_id ?? null;
}
type Item = { class_session_id: string; kind: string; previous_starts_at: string | null; starts_at: string | null; room_name: string | null };
/** The items rule, read as the owner role would inside a definer (the helper is not granted to the app). */
async function itemsOf(tx: Tx, noticeId: string, studentId: string): Promise<Item[]> {
  return rows<Item>(
    tx,
    sql`select class_session_id::text, kind, previous_starts_at::text, starts_at::text, room_name
          from app_schedule_notice_message_items(${await requestFor(tx, noticeId, studentId)}::uuid)`,
  );
}
/** The student-kind request the job files for (notice, student); idempotent. Returns its id. */
async function requestFor(tx: Tx, noticeId: string, studentId: string): Promise<string> {
  await tx.execute(
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
        select ${A.id}, n.branch_id, 'schedule_change', 'student', ${studentId}, 'schedule_notice', n.id
          from schedule_notice n where n.id = ${noticeId}
        on conflict do nothing`,
  );
  const [m] = await rows<{ id: string }>(
    tx,
    sql`select id::text from message where related_type = 'schedule_notice' and related_id = ${noticeId}
          and student_id = ${studentId} and recipient_kind = 'student'`,
  );
  return m.id;
}
type Values = { related_ok: boolean; cancelled: boolean; class_name: string | null; previous_starts_at: string | null;
  session_starts_at: string | null; change_kind: string | null; change_count: number | null; room_name: string | null; student_name: string | null };
async function valuesOf(tx: Tx, messageId: string): Promise<Values> {
  const [v] = await rows<Values>(
    tx,
    sql`select related_ok, cancelled, class_name, previous_starts_at::text, session_starts_at::text, change_kind, change_count,
               room_name, student_name from app_message_render_values(${messageId}::uuid)`,
  );
  return v;
}
const iso = (t: string | null) => (t === null ? null : new Date(t).toISOString());

// ===== Gathering =================================================================================
describe("app_schedule_notice_collect: one notice per staff member, branch and window (AC1)", () => {
  it("the staff message log opens a schedule change message and names its notice, without a link", async () => {
    const d = await inRollback(seeded("owner"), async (tx) => {
      const [s1] = await upcoming(tx, C1.id);
      const change = await move(tx, s1, 2);
      await collect(tx, 11);
      const notice = (await noticeOf(tx, change))!;
      const id = await requestFor(tx, notice, S1.studentId);
      const owner = seeded("owner");
      await as(tx, owner);
      return getMessage({ tenantId: A.id, userId: owner.userId!, role: "owner", branchIds: owner.branchIds }, id, "log", { tx });
    });
    expect(d!.messageType).toBe("schedule_change");
    expect(d!.related.type).toBe("schedule_notice");
    expect(d!.related.href).toBeNull();
    expect(d!.related.label).toMatch(/^\d\d\/\d\d\/\d{4} \d\d:\d\d$/);
  });

  it("combines a manager's move and cancel into one notice; one row per affected student", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1, s2] = await upcoming(tx, C1.id);
      const moved = await move(tx, s1, 2);
      const cancelled = await cancel(tx, s2);
      await collect(tx, 5); // the window is still open
      const earlyNotice = await noticeOf(tx, moved);
      const got = await collect(tx, 11);
      const n1 = await noticeOf(tx, moved);
      const n2 = await noticeOf(tx, cancelled);
      const [notice] = await rows<{ changed_by: string; branch_id: string; span: string }>(
        tx,
        sql`select changed_by::text, branch_id::text, (window_ends_at - window_starts_at)::text as span from schedule_notice where id = ${n1}`,
      );
      const items = await itemsOf(tx, n1!, S1.studentId);
      const again = (await collect(tx, 11)).filter((g) => g.notice_id === n1); // gathered once
      return { s1, s2, earlyNotice, got: got.filter((g) => g.notice_id === n1), n1, n2, notice, items, again };
    });
    expect(r.earlyNotice).toBeNull();
    expect(r.n1).not.toBeNull();
    expect(r.n2).toBe(r.n1);
    expect(r.notice).toEqual({ changed_by: seeded("branch_manager").userId, branch_id: B1, span: "00:10:00" });
    expect(r.got).toEqual([{ notice_id: r.n1, branch_id: B1, student_id: S1.studentId }]);
    expect(r.items.map((i) => [i.class_session_id, i.kind])).toEqual([
      [r.s1.id, "moved"],
      [r.s2.id, "cancelled"],
    ]);
    expect(iso(r.items[0].previous_starts_at)).toBe(iso(r.s1.starts_at));
    expect(iso(r.items[1].starts_at)).toBeNull();
    expect(r.again.length).toBe(0);
  });

  it("two staff members' changes go into two notices", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1, s2] = await upcoming(tx, C1.id);
      const byManager = await move(tx, s1, 2);
      await as(tx, seeded("owner"));
      const byOwner = await move(tx, s2, 2);
      await collect(tx);
      return { m: await noticeOf(tx, byManager), o: await noticeOf(tx, byOwner) };
    });
    expect(r.m).not.toBeNull();
    expect(r.o).not.toBeNull();
    expect(r.m).not.toBe(r.o);
  });

  it("the window runs from the first change: a change 15 minutes later is a new notice, 5 minutes later the same one", async () => {
    // Back-dating changed_at needs the owner role (the log is append-only for the app).
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [s1, s2, s3] = await upcoming(tx, C1.id);
        const a = await move(tx, s1, 2);
        const b = await move(tx, s2, 2);
        await tx.execute(sql`update schedule_change set changed_at = now() - interval '15 minutes' where id = ${a}`);
        const c = await move(tx, s3, 2);
        await tx.execute(sql`update schedule_change set changed_at = now() - interval '5 minutes' where id = ${c}`);
        await collect(tx, 11);
        return { a: await noticeOf(tx, a), b: await noticeOf(tx, b), c: await noticeOf(tx, c) };
      },
      own.db,
    );
    expect(r.a).not.toBeNull();
    expect(r.b).toBe(r.c);
    expect(r.a).not.toBe(r.b);
  });

  it("a setting changes the window", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await tx.execute(
        sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'messaging.schedule_change_window_minutes', '30'::jsonb)
            on conflict (tenant_id, key) do update set value = excluded.value`,
      );
      await as(tx, seeded("branch_manager"));
      const [s1] = await upcoming(tx, C1.id);
      const id = await move(tx, s1, 2);
      await collect(tx, 11);
      const at11 = await noticeOf(tx, id);
      await collect(tx, 31);
      return { at11, at31: await noticeOf(tx, id) };
    });
    expect(r.at11).toBeNull();
    expect(r.at31).not.toBeNull();
  });
});

// ===== What a student is told ====================================================================
describe("app_schedule_notice_collect: two collects at once (#399 item 5)", () => {
  it("gather one change once: each student gets one row in total and the change is in one notice", async () => {
    // Needs committed rows (a second connection cannot see an open transaction), so the log row is
    // written for real and removed by the owner role afterwards (the notice itself cannot be deleted, see below), with the session put back as it was.
    const manager = seeded("branch_manager");
    const made = await withTenant(
      manager,
      async (tx) => {
        // upcoming() shifts the class's scheduled sessions by whole weeks and this transaction commits: remember the times.
        const existing = await rows<{ id: string; starts_at: string; ends_at: string }>(
          tx,
          sql`select id::text, starts_at::text, ends_at::text from class_session where class_id = ${C1.id} and status = 'scheduled'`,
        );
        const [s1] = await upcoming(tx, C1.id);
        const before = (await rows<{ status: string; version: number }>(tx, sql`select status, version from class_session where id = ${s1.id}`))[0];
        return { s1, before, existing, changeId: await move(tx, s1, 2) };
      },
      app.db,
    );
    try {
      const runCollect = () =>
        withTenant(
          system(),
          async (tx) => rows<Collected>(tx, sql`select notice_id::text, branch_id::text, student_id::text from app_schedule_notice_collect(now() + interval '11 minutes')`),
          app.db,
        );
      const [first, second] = await Promise.all([runCollect(), runCollect()]);
      const mine = [...first, ...second].filter((g) => g.branch_id === B1 && g.student_id === S1.studentId);
      expect(mine, "the student's row comes back from exactly one of the two calls").toHaveLength(1);
      const notices = await withTenant(
        system(),
        (tx) => rows<{ notice_id: string }>(tx, sql`select notice_id::text from schedule_notice_change where schedule_change_id = ${made.changeId}`),
        app.db,
      );
      expect(notices).toHaveLength(1);
      expect(notices[0].notice_id).toBe(mine[0].notice_id);
      const noticeRows = await withTenant(
        system(),
        (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from schedule_notice where id = ${mine[0].notice_id}`),
        app.db,
      );
      expect(noticeRows[0].n).toBe(1);
    } finally {
      await withTenant(
        seeded("owner"),
        async (tx) => {
          // schedule_notice has no delete policy (not even for the owner role): the notice stays, empty once its change is deleted
          // (the cascade removes its items); no other test reads notices of this tenant by count.
          await tx.execute(sql`delete from schedule_change where id = ${made.changeId}`);
          await tx.execute(
            sql`update class_session set status = ${made.before.status}, starts_at = ${made.s1.starts_at}::timestamptz, ends_at = ${made.s1.ends_at}::timestamptz,
                  room_id = ${made.s1.room_id}::uuid, version = ${made.before.version} where id = ${made.s1.id}`,
          );
          // Put every scheduled session of the class back on its seeded time (two steps: (tenant, class, starts_at) is unique row by row).
          await tx.execute(sql`update class_session set starts_at = starts_at + interval '100 years', ends_at = ends_at + interval '100 years' where class_id = ${C1.id} and status = 'scheduled'`);
          for (const e of made.existing) {
            await tx.execute(sql`update class_session set starts_at = ${e.starts_at}::timestamptz, ends_at = ${e.ends_at}::timestamptz where id = ${e.id}::uuid`);
          }
        },
        own.db,
      );
    }
  });
});

describe("items: horizon, undo, roster, pauses, kinds (AC1-AC3)", () => {
  it("no item for a session more than 60 days ahead; the horizon is a setting (AC2)", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1] = await upcoming(tx, C1.id);
      // An extra session 70 days ahead (the seed's TN1-A sessions end within 60 days).
      const far = await add(tx, s1, new Date(Date.now() + 70 * 86400_000).toISOString(), new Date(Date.now() + 70 * 86400_000 + 5400_000).toISOString());
      const got = await collect(tx);
      const [{ id: changeId }] = await rows<{ id: string }>(tx, sql`select id::text from schedule_change where class_session_id = ${far.id}`);
      const n = (await noticeOf(tx, changeId))!;
      const items60 = await itemsOf(tx, n, S1.studentId);
      await as(tx, seeded("owner"));
      await tx.execute(
        sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'messaging.schedule_change_horizon_days', '120'::jsonb)
            on conflict (tenant_id, key) do update set value = excluded.value`,
      );
      await as(tx, system());
      const items120 = await itemsOf(tx, n, S1.studentId);
      return { n, got: got.filter((g) => g.notice_id === n), items60, items120 };
    });
    expect(r.n).toBeTruthy();
    expect(r.got).toEqual([]);
    expect(r.items60).toEqual([]);
    expect(r.items120.map((i) => i.kind)).toEqual(["added"]);
  });

  it("an undo inside the window leaves nothing to send (AC3)", async () => {
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [s1] = await upcoming(tx, C1.id);
        const there = await move(tx, s1, 2);
        await backdate(tx, there, 3);
        await move(tx, await current(tx, s1.id), -2); // moved back 3 minutes later: net nothing
        const got = await collect(tx);
        const n = (await noticeOf(tx, there))!;
        return { n, got: got.filter((g) => g.notice_id === n), items: await itemsOf(tx, n, S1.studentId) };
      },
      own.db,
    );
    expect(r.n).toBeTruthy();
    expect(r.got).toEqual([]);
    expect(r.items).toEqual([]);
  });

  it("an undo after the notice, before sending, cancels its message; a second change supersedes it (AC3)", async () => {
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [s1, s2] = await upcoming(tx, C1.id);
        // Undo: the first notice's message becomes obsolete, the undo's notice messages nobody.
        const there = await move(tx, s1, 2);
        await backdate(tx, there, 60);
        await collect(tx);
        const n1 = (await noticeOf(tx, there))!;
        const m1 = await requestFor(tx, n1, S1.studentId);
        const before = await valuesOf(tx, m1);
        await as(tx, seeded("branch_manager"));
        const back = await move(tx, await current(tx, s1.id), -2);
        await backdate(tx, back, 40);
        const undoGot = await collect(tx);
        const n2 = (await noticeOf(tx, back))!;
        const after = await valuesOf(tx, m1);
        // Supersede: s2 moved (notice 3, message queued), then moved again (notice 4 carries it).
        await as(tx, seeded("branch_manager"));
        const first = await move(tx, s2, 2);
        await backdate(tx, first, 20);
        await collect(tx);
        const n3 = (await noticeOf(tx, first))!;
        const m3 = await requestFor(tx, n3, S1.studentId);
        await as(tx, seeded("branch_manager"));
        const second = await move(tx, await current(tx, s2.id), 1);
        const got4 = await collect(tx);
        const n4 = (await noticeOf(tx, second))!;
        const m4 = await requestFor(tx, n4, S1.studentId);
        return { s2, n1, n2, n3, n4, before, after, undoGot: undoGot.filter((g) => g.notice_id === n2), m3: await valuesOf(tx, m3),
          m4: await valuesOf(tx, m4), got4: got4.filter((g) => g.notice_id === n4) };
      },
      own.db,
    );
    expect(new Set([r.n1, r.n2, r.n3, r.n4]).size).toBe(4);
    expect(r.before).toMatchObject({ related_ok: true, cancelled: false, change_kind: "moved", change_count: 1 });
    expect(r.undoGot).toEqual([]);
    expect(r.after).toMatchObject({ related_ok: true, cancelled: true });
    expect(r.got4.length).toBe(1);
    expect(r.m3.cancelled).toBe(true);
    expect(r.m4).toMatchObject({ cancelled: false, change_kind: "moved", change_count: 1 });
    // From the original start (the family never heard of the first move) to the latest one.
    expect(iso(r.m4.previous_starts_at)).toBe(iso(r.s2.starts_at));
    expect(iso(r.m4.session_starts_at)).toBe(new Date(new Date(r.s2.starts_at).getTime() + 3 * 3600_000).toISOString());
  });

  it("once the family was told, the next message starts from what they were told", async () => {
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [s1] = await upcoming(tx, C1.id);
        const first = await move(tx, s1, 2);
        await backdate(tx, first, 30);
        await collect(tx);
        const m1 = await requestFor(tx, (await noticeOf(tx, first))!, S1.studentId);
        await tx.execute(
          sql`update message set status = 'sent', sent_at = now(), channel = 'fake', rendered_text = 'x', cost_vnd = 0, attempts = 1 where id = ${m1}`,
        );
        await as(tx, seeded("branch_manager"));
        const now1 = await current(tx, s1.id);
        const back = await move(tx, now1, -2);
        await collect(tx);
        const m2 = await requestFor(tx, (await noticeOf(tx, back))!, S1.studentId);
        return { s1, now1, v: await valuesOf(tx, m2) };
      },
      own.db,
    );
    expect(r.v).toMatchObject({ cancelled: false, change_kind: "moved" });
    expect(iso(r.v.previous_starts_at)).toBe(iso(r.now1.starts_at));
    expect(iso(r.v.session_starts_at)).toBe(iso(r.s1.starts_at));
  });

  it("only students on the roster that day: not one who left, not one paused that day", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const [s] = await upcoming(tx, C3.id);
      const day = (await rows<{ d: string }>(tx, sql`select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as d from class_session where id = ${s.id}`))[0].d;
      await tx.execute(
        sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
            values (${A.id}, ${B2}, ${S3a.enrolmentId}, ${day}::date, ${day}::date + 7, 'Gia đình đi xa (mẫu)')`,
      );
      await as(tx, seeded("sales")); // sales of branch 2 plan schedules (defaults row 41)
      const id = await move(tx, s, 2);
      const got = await collect(tx);
      const n = (await noticeOf(tx, id))!;
      return { got: got.filter((g) => g.notice_id === n).map((g) => g.student_id) };
    });
    expect(r.got).toContain(S3b.studentId);
    expect(r.got).not.toContain(S3a.studentId);
    expect(r.got).not.toContain(S3left.studentId);
  });

  it("kinds: room change, substitute, added session; a closure undone (cancel + put back) cancels out", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1, s2, s3, s4] = await upcoming(tx, C1.id);
      await move(tx, s1, 0, ROOM_102); // same times, other room
      await substitute(tx, s2, T2.id);
      const extra = await add(tx, s3, new Date(new Date(s3.starts_at).getTime() + 26 * 3600_000).toISOString(),
        new Date(new Date(s3.ends_at).getTime() + 26 * 3600_000).toISOString());
      const cancelled = await cancel(tx, s4);
      await add(tx, s4, s4.starts_at, s4.ends_at, "replacement", cancelled); // put back at its own times
      await collect(tx);
      const n = (await noticeOf(tx, cancelled))!;
      const m = await requestFor(tx, n, S1.studentId);
      const items = await rows<{ class_session_id: string; kind: string; room_name: string | null; previous_room_name: string | null }>(
        tx,
        sql`select class_session_id::text, kind, room_name, previous_room_name from app_schedule_notice_message_items(${m}::uuid)`,
      );
      return { s1, s2, extra, items, v: await valuesOf(tx, m) };
    });
    expect(r.items.map((i) => [i.class_session_id, i.kind])).toEqual([
      [r.s1.id, "room"],
      [r.s2.id, "teacher"],
      [r.extra.id, "added"],
    ]);
    expect(r.items[0].room_name).not.toBe(r.items[0].previous_room_name);
    expect(r.v).toMatchObject({ change_kind: "room", change_count: 3, class_name: C1.name });
    expect(r.v.room_name).toBe(r.items[0].room_name);
  });

  it("a session put back at its own times with another room or teacher is one room or teacher change (#399)", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1, s2, s3, s4, s5] = await upcoming(tx, C1.id);
      const back = async (s: Sess, other: { roomId?: string; teacherId?: string }) => add(tx, s, s.starts_at, s.ends_at, "replacement", await cancel(tx, s), other);
      const room = await back(s1, { roomId: ROOM_102 });
      const teacher = await back(s2, { teacherId: T2.id });
      const both = await back(s3, { roomId: ROOM_102, teacherId: T2.id });
      // Same class teacher, now with a substitute: the effective teacher differs.
      const covered = await back(s4, {});
      await substitute(tx, covered, T2.id);
      // The substitute the family already knew of (no new log row) now teaches it as its teacher: nothing changed.
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id}::uuid where id = ${s5.id}`);
      const cancelled5 = await cancel(tx, s5);
      await add(tx, s5, s5.starts_at, s5.ends_at, "replacement", cancelled5, { teacherId: T2.id });
      const got = await collect(tx);
      const n = (await noticeOf(tx, cancelled5))!;
      const m = await requestFor(tx, n, S1.studentId);
      const items = await rows<Item & { previous_room_name: string | null }>(
        tx,
        sql`select class_session_id::text, kind, previous_starts_at::text, starts_at::text, room_name, previous_room_name
              from app_schedule_notice_message_items(${m}::uuid)`,
      );
      return { s1, room, teacher, both, covered, got: got.filter((g) => g.notice_id === n), items, v: await valuesOf(tx, m) };
    });
    expect(r.got).toHaveLength(1);
    expect(r.items.map((i) => [i.class_session_id, i.kind])).toEqual([
      [r.room.id, "room"],
      [r.teacher.id, "teacher"],
      [r.both.id, "room"],
      [r.covered.id, "teacher"],
    ]);
    for (const i of r.items) expect(iso(i.previous_starts_at)).toBe(iso(i.starts_at));
    expect(r.items[0].room_name).not.toBe(r.items[0].previous_room_name);
    expect(r.items[1].room_name).toBe(r.items[1].previous_room_name);
    expect(r.v).toMatchObject({ cancelled: false, change_kind: "room", change_count: 4, room_name: r.items[0].room_name });
    expect(iso(r.v.session_starts_at)).toBe(iso(r.s1.starts_at));
  });

  it("changes of one transaction are read in the order they were written, not by their random id (#399)", async () => {
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        await tx.execute(
          sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
              values (${A.id}, ${childEnrolment.branchId}, ${C1.id}, ${childEnrolment.id}, ${child}, '2026-11-02')`,
        );
        const [s1] = await upcoming(tx, C1.id);
        const first = await move(tx, s1, 1);
        const second = await move(tx, await current(tx, s1.id), 1);
        // Ids in the opposite order of the writes; changed_at is the same.
        await tx.execute(sql`update schedule_change set id = 'ffffffff-ffff-4fff-bfff-ffffffffffff' where id = ${first}`);
        await tx.execute(sql`update schedule_change set id = '00000000-0000-4000-8000-000000000001' where id = ${second}`);
        const [{ times }] = await rows<{ times: number }>(tx, sql`select count(distinct changed_at)::int as times from schedule_change where class_session_id = ${s1.id}`);
        await collect(tx);
        const n = (await noticeOf(tx, "ffffffff-ffff-4fff-bfff-ffffffffffff"))!;
        const items = await itemsOf(tx, n, S1.studentId);
        await as(tx, anonymousContext(A.id));
        const marks = await rows<{ original_starts_at: string | null }>(
          tx,
          sql`select original_starts_at::text from app_portal_session_changes(${portal.id}::uuid, ${child}::uuid, array[${s1.id}]::uuid[])`,
        );
        return { s1, times, items, marks };
      },
      own.db,
    );
    const start = new Date(r.s1.starts_at).getTime();
    expect(r.times).toBe(1);
    expect(r.items).toHaveLength(1);
    expect(r.items[0].kind).toBe("moved");
    expect(iso(r.items[0].previous_starts_at)).toBe(new Date(start).toISOString());
    expect(iso(r.items[0].starts_at)).toBe(new Date(start + 2 * 3600_000).toISOString());
    expect(r.marks.map((m) => iso(m.original_starts_at))).toEqual([new Date(start).toISOString()]);
  });
});

// ===== Who may do what ===========================================================================
describe("row security and definers", () => {
  it("only the system actor gathers; the app cannot write the tables; staff cannot file schedule_change", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const out: Record<string, string | undefined> = {};
      for (const role of ["owner", "branch_manager", "sales", "teacher"] as const) {
        await as(tx, seeded(role));
        out[`collect_${role}`] = (await fails(tx, sql`select * from app_schedule_notice_collect(now())`)).code;
      }
      await as(tx, anonymousContext(A.id));
      out.collect_anonymous = (await fails(tx, sql`select * from app_schedule_notice_collect(now())`)).code;
      await as(tx, seeded("owner"));
      out.items_user = (await fails(tx, sql`select * from app_schedule_notice_message_items(gen_random_uuid())`)).code;
      out.helper = (await fails(tx, sql`select * from app_schedule_notice_student_items(gen_random_uuid(), gen_random_uuid(), now())`)).code;
      await as(tx, system());
      out.insert_system = (await fails(
        tx,
        sql`insert into schedule_notice (tenant_id, branch_id, window_starts_at, window_ends_at) values (${A.id}, ${B1}, now(), now() + interval '1 minute')`,
      )).code;
      // A staff request about a notice: refused (app_message_related_belongs has no schedule_notice case).
      await as(tx, seeded("branch_manager"));
      const [s1] = await upcoming(tx, C1.id);
      const id = await move(tx, s1, 2);
      await collect(tx);
      const n = (await noticeOf(tx, id))!;
      await as(tx, seeded("owner"));
      out.staff_request = (await fails(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by)
            values (${A.id}, ${B1}, 'schedule_change', 'student', ${S1.studentId}, 'schedule_notice', ${n}, ${seeded("owner").userId as string})`,
      )).code;
      out.old_pair = (await fails(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by)
            values (${A.id}, ${B1}, 'schedule_change', 'student', ${S1.studentId}, 'class_session', ${s1.id}, ${seeded("owner").userId as string})`,
      )).code;
      const reads: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "sales", "teacher", "hr", "accountant"] as const) {
        await as(tx, seeded(role));
        reads[role] = (await rows(tx, sql`select 1 from schedule_notice where id = ${n}`)).length
          + (await rows(tx, sql`select 1 from schedule_notice_change where notice_id = ${n}`)).length;
      }
      // A branch manager of the other branch only (branch isolation of both tables).
      await as(tx, { ...seeded("branch_manager"), branchIds: [B2] });
      reads.otherBranch = (await rows(tx, sql`select 1 from schedule_notice where id = ${n}`)).length
        + (await rows(tx, sql`select 1 from schedule_notice_change where notice_id = ${n}`)).length;
      await as(tx, seeded("owner", B));
      reads.otherTenant = (await rows(tx, sql`select 1 from schedule_notice where id = ${n}`)).length;
      return { out, reads };
    });
    expect(r.out).toMatchObject({
      collect_owner: "42501", collect_branch_manager: "42501", collect_sales: "42501", collect_teacher: "42501",
      collect_anonymous: "42501", items_user: "42501", helper: "42501", insert_system: "42501",
      staff_request: "42501", old_pair: "23514",
    });
    expect(r.reads).toEqual({ owner: 2, branch_manager: 2, sales: 0, teacher: 0, hr: 0, accountant: 0, otherBranch: 0, otherTenant: 0 });
  });

  it("the worker's read: related_ok false for a notice of another branch; nothing for another tenant", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1] = await upcoming(tx, C1.id);
      const id = await move(tx, s1, 2);
      await collect(tx);
      const n = (await noticeOf(tx, id))!;
      // Filed under branch 2 (the system actor is not checked at insert) for a branch-2 student.
      const [{ id: wrong }] = await rows<{ id: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
            values (${A.id}, ${B2}, 'schedule_change', 'student', ${S3b.studentId}, 'schedule_notice', ${n}) returning id::text`,
      );
      const good = await requestFor(tx, n, S1.studentId);
      const v = await valuesOf(tx, wrong);
      const items = await rows(tx, sql`select 1 from app_schedule_notice_message_items(${wrong}::uuid)`);
      await as(tx, system(B));
      const other = await rows(tx, sql`select 1 from app_message_render_values(${good}::uuid)`);
      return { v, items: items.length, other: other.length };
    });
    expect(r.v).toMatchObject({ related_ok: false, cancelled: null, change_kind: null, change_count: null });
    expect(r.items).toBe(0);
    expect(r.other).toBe(0);
  });

  it("another tenant's job gathers nothing of this tenant", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s1] = await upcoming(tx, C1.id);
      const id = await move(tx, s1, 2);
      const other = await collect(tx, 11, B);
      await as(tx, system());
      return { other: other.length, notice: await noticeOf(tx, id) };
    });
    expect(r.notice).toBeNull();
    expect(r.other).toBeGreaterThanOrEqual(0);
  });
});

// ===== Portal marks ==============================================================================
describe("app_portal_session_changes (AC4)", () => {
  it("marks the child's changed sessions: original time, added, room, substitute; nothing for others", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      await tx.execute(
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
            values (${A.id}, ${childEnrolment.branchId}, ${C1.id}, ${childEnrolment.id}, ${child}, '2026-11-02')`,
      );
      const [s1, s2, s3, s4] = await upcoming(tx, C1.id);
      await move(tx, s1, 2);
      await move(tx, s2, 0, ROOM_102);
      await substitute(tx, s3, T2.id);
      const extra = await add(tx, s4, new Date(new Date(s4.starts_at).getTime() + 26 * 3600_000).toISOString(),
        new Date(new Date(s4.ends_at).getTime() + 26 * 3600_000).toISOString());
      const ids = `{${[s1.id, s2.id, s3.id, s4.id, extra.id].join(",")}}`;
      await as(tx, anonymousContext(A.id));
      const marks = await rows<{ class_session_id: string; original_starts_at: string | null; added_as: string | null; room_changed: boolean; substitute: boolean }>(
        tx,
        sql`select class_session_id::text, original_starts_at::text, added_as, room_changed, substitute
              from app_portal_session_changes(${portal.id}::uuid, ${child}::uuid, ${ids}::uuid[])`,
      );
      const other = await rows(tx, sql`select 1 from app_portal_session_changes(${portal.id}::uuid, ${S1.studentId}::uuid, ${ids}::uuid[])`);
      const tooMany = await fails(
        tx,
        sql`select 1 from app_portal_session_changes(${portal.id}::uuid, ${child}::uuid, array_fill(gen_random_uuid(), array[51]))`,
      );
      await as(tx, seeded("owner"));
      const staff = await fails(tx, sql`select 1 from app_portal_session_changes(${portal.id}::uuid, ${child}::uuid, ${ids}::uuid[])`);
      // The message to the portal guardian carries the account for the {lien_ket} link (a link type).
      await collect(tx);
      const [{ id: changeId }] = await rows<{ id: string }>(tx, sql`select id::text from schedule_change where class_session_id = ${s1.id}`);
      const n = (await noticeOf(tx, changeId))!;
      const [{ id: gm }] = await rows<{ id: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
            values (${A.id}, ${B1}, 'schedule_change', 'guardian', ${child}, ${portal.guardianId}, 'schedule_notice', ${n}) returning id::text`,
      );
      const [{ portal_account_id: link }] = await rows<{ portal_account_id: string | null }>(
        tx,
        sql`select portal_account_id::text from app_message_render_values(${gm}::uuid)`,
      );
      return { s1, s2, s3, s4, extra, marks, other: other.length, tooMany: tooMany.code, staff: staff.code, link };
    });
    const byId = Object.fromEntries(r.marks.map((m) => [m.class_session_id, m]));
    expect(iso(byId[r.s1.id].original_starts_at)).toBe(iso(r.s1.starts_at));
    expect(byId[r.s2.id]).toMatchObject({ original_starts_at: null, room_changed: true, substitute: false });
    expect(byId[r.s3.id]).toMatchObject({ original_starts_at: null, room_changed: false, substitute: true });
    expect(byId[r.extra.id]).toMatchObject({ added_as: "added" });
    expect(byId[r.s4.id]).toBeUndefined(); // no change logged
    expect(r.other).toBe(0);
    expect(r.tooMany).toBe("54000");
    expect(r.staff).toBe("42501");
    expect(r.link).toBe(portal.id);
  });
});

// ===== Rollback ==================================================================================
describe("rollback 0133", () => {
  it("refuses while a message about a notice exists; down and up again; the chain", async () => {
    // 0135 (#378, idx 104) is newer and replaces 0133's message functions: ROLLBACK_0133 runs it
    // first and REAPPLY_0133 re-applies it last.
    expect(ROLLBACK_0133).toBe(`${ROLLBACK_0135}\n${CLEAR_0133}\n${DOWN_0133}`);
    expect(REAPPLY_0133).toBe(`${UP_0133}\n${REAPPLY_0135}`);
    // 0136 (#119, idx 105) is newer still, reached only through 0135, once.
    expect(ROLLBACK_0121.split(DOWN_0136).length).toBe(2);
    expect(REAPPLY_0121.split(UP_0136).length).toBe(2);
    // 0132 (#126, idx 102) is older: ROLLBACK_0132 runs 0133's first and REAPPLY_0132 (= UP_0132 +
    // REAPPLY_0133) re-applies it last; ROLLBACK_0130 and older reach it only through 0132 (no
    // second copy).
    expect(ROLLBACK_0132).toBe(`${ROLLBACK_0133}\n${CLEAR_0132}\n${DOWN_0132}`);
    expect(REAPPLY_0132).toBe(`${UP_0132}\n${REAPPLY_0133}`);
    expect(ROLLBACK_0130).toBe(`${ROLLBACK_0132}\n${DOWN_0130}`);
    expect(REAPPLY_0130).toBe(`${UP_0130}\n${REAPPLY_0132}`);
    expect(ROLLBACK_0130.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0130.split(UP_0133).length).toBe(2);
    expect(ROLLBACK_0130.split(DOWN_0132).length).toBe(2);
    expect(REAPPLY_0130.split(UP_0132).length).toBe(2);
    expect(ROLLBACK_0129).toBe(`${ROLLBACK_0130}\n${DOWN_0129}`);
    expect(REAPPLY_0129).toBe(`${UP_0129}\n${REAPPLY_0130}`);
    expect(ROLLBACK_0129.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0129.split(UP_0133).length).toBe(2);
    expect(ROLLBACK_0125).toBe(`${ROLLBACK_0129}\n${CLEAR_0125}\n${DOWN_0125}`);
    expect(REAPPLY_0125).toBe(`${UP_0125}\n${REAPPLY_0129}`);
    expect(ROLLBACK_0125.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0125.split(UP_0133).length).toBe(2);
    expect(ROLLBACK_0124).toBe(`${ROLLBACK_0125}\n${DOWN_0124}`);
    expect(REAPPLY_0124).toBe(`${UP_0124}\n${REAPPLY_0125}`);
    expect(ROLLBACK_0124.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0124.split(UP_0133).length).toBe(2);
    expect(ROLLBACK_0122.startsWith(`${ROLLBACK_0124}\n`)).toBe(true);
    expect(REAPPLY_0122.endsWith(`\n${REAPPLY_0124}`)).toBe(true);
    expect(ROLLBACK_0121.startsWith(`${ROLLBACK_0122}\n`)).toBe(true);
    expect(REAPPLY_0121.endsWith(`\n${REAPPLY_0122}`)).toBe(true);
    expect(ROLLBACK_0121.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0121.split(UP_0133).length).toBe(2);
    const r = await inRollback(
      system(),
      async (tx) => {
        await as(tx, seeded("branch_manager"));
        const [s1] = await upcoming(tx, C1.id);
        const id = await move(tx, s1, 2);
        await collect(tx);
        await requestFor(tx, (await noticeOf(tx, id))!, S1.studentId);
        await tx.execute(sql`reset app.tenant_id; reset app.actor_type; reset app.branch_ids; reset app.user_id; reset app.role`);
        const refused = await fails(tx, sql.raw(DOWN_0133));
        await tx.execute(sql.raw(ROLLBACK_0133));
        const gone = await rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from pg_proc where proname in ('app_schedule_notice_collect', 'app_portal_session_changes',
                'app_schedule_notice_student_items', 'app_schedule_notice_obsolete', 'app_schedule_notice_message_items')`,
        );
        const tables = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pg_class where relname in ('schedule_notice', 'schedule_notice_change')`);
        await tx.execute(sql.raw(REAPPLY_0133));
        const back = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pg_class where relname in ('schedule_notice', 'schedule_notice_change')`);
        return { refused: refused.message, gone: gone[0].n, tables: tables[0].n, back: back[0].n };
      },
      own.db,
    );
    expect(r.refused).toMatch(/schedule_notice/);
    expect(r).toMatchObject({ gone: 0, tables: 0, back: 2 });
  });
});

describe("rollback 0163 (#399)", () => {
  it("numbers the existing log by changed_at, replacements last; down and up again keep every row", async () => {
    expect(ROLLBACK_0162).toBe(`${ROLLBACK_0163}\n${DOWN_0162}`);
    expect(REAPPLY_0162).toBe(`${UP_0162}\n${REAPPLY_0163}`);
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [s1, s2] = await upcoming(tx, C1.id);
        const cancelled = await cancel(tx, s1);
        const extra = await add(tx, s1, s1.starts_at, s1.ends_at, "replacement", cancelled);
        const seqs = () =>
          rows<{ kind: string; seq: number }>(
            tx,
            sql`select kind, seq::int as seq from schedule_change where class_session_id in (${s1.id}, ${extra.id}) order by seq`,
          );
        const before = await rows<{ n: number }>(tx, sql`select count(*)::int as n from schedule_change`);
        const column = () => rows<{ n: number }>(tx, sql`select count(*)::int as n from information_schema.columns where table_name = 'schedule_change' and column_name = 'seq'`);
        await tx.execute(sql.raw(ROLLBACK_0163));
        const gone = (await column())[0].n;
        await tx.execute(sql.raw(REAPPLY_0163));
        const renumbered = await seqs();
        const after = await rows<{ n: number }>(tx, sql`select count(*)::int as n from schedule_change`);
        // The sequence goes on after the numbered rows, and row security is forced again.
        const moved = await move(tx, s2, 1);
        const [last] = await rows<{ newest: boolean }>(tx, sql`select seq = (select max(seq) from schedule_change) as newest from schedule_change where id = ${moved}`);
        const [rls] = await rows<{ forced: boolean }>(tx, sql`select relforcerowsecurity as forced from pg_class where relname = 'schedule_change'`);
        return { before: before[0].n, after: after[0].n, gone, renumbered, newest: last.newest, forced: rls.forced };
      },
      own.db,
    );
    expect(r.gone).toBe(0);
    expect(r.after).toBe(r.before);
    expect(r.renumbered.map((x) => x.kind)).toEqual(["cancelled", "replacement"]);
    expect(r.newest).toBe(true);
    expect(r.forced).toBe(true);
  });
});
