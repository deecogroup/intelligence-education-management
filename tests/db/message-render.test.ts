// Message rendering and fan-out for the queue worker (issue #80, drizzle/0033_message_render.sql,
// ADR 0011 §3, §3a). Runs as the APP role. Every case runs in a rolled-back transaction: the
// facts are read the staff way (as the owner, who sees every record), then the worker's view is
// read as the system actor.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { MESSAGE_FINAL_STATUSES, MESSAGE_RELATED_TYPE_OF, MESSAGE_TYPES, type MessageType, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { anonymousContext, contextSettings, type RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { sentMessageSeedId } from "../../scripts/db/seed-lib.mts";
import { dropAuditRowsOutside, dropMessagesRefusedByRollback } from "./audit-rollback";
import { DOWN_0094, REAPPLY_0094, ROLLBACK_0094 } from "./rollback-0094";
import { DOWN_0096 } from "./rollback-0096";

const [A, B] = SEED_TENANTS;

const userOf = (role: StaffRole, t = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t = A): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const system = (t = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
type PgErr = { code?: string; message: string };
async function pgError(p: Promise<unknown>): Promise<PgErr> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; code?: string; cause?: { message?: string; code?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      db ?? app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
/** Run `q` in a savepoint and return its error, so the transaction goes on. */
async function failsInSavepoint(tx: Tx, q: ReturnType<typeof sql>): Promise<PgErr> {
  return pgError(tx.transaction(async (sp) => sp.execute(q)));
}

const MADE_UP_ID = "00000000-0000-4000-8000-0000000f0032";
const portal = A.records.portalAccount;

type Pick = { related_id: string; student_id: string; branch_id: string; guardian_id: string };
/**
 * As the owner (sees every record): a record of `relatedType` that belongs to a student of its
 * branch with a linked guardian, preferring the seed portal account's guardian and children.
 */
async function pick(tx: Tx, relatedType: string): Promise<Pick> {
  const pref = sql`(sg.guardian_id = ${portal.guardianId})::int desc`;
  // On the roster on the session's day (joined_on <= local date <= left_on).
  const roster = (cls: ReturnType<typeof sql>, startsAt: ReturnType<typeof sql>) =>
    sql`join tenant t on true
        join class_enrolment ce on ce.class_id = ${cls}
         and ce.joined_on <= (${startsAt} at time zone t.time_zone)::date
         and (ce.left_on is null or ce.left_on >= (${startsAt} at time zone t.time_zone)::date)
        join student_guardian sg on sg.student_id = ce.student_id`;
  const q: Record<string, ReturnType<typeof sql>> = {
    student: sql`select s.id as related_id, s.id as student_id, s.branch_id, sg.guardian_id
                 from student s join student_guardian sg on sg.student_id = s.id`,
    // A course sold by sessions with sessions used, so sessions_left is a real subtraction.
    enrolment: sql`select e.id as related_id, e.student_id, e.branch_id, sg.guardian_id
                   from enrolment e join student_guardian sg on sg.student_id = e.student_id
                  where e.sessions_purchased is not null and exists (
                          select 1 from attendance a join class_enrolment ce on ce.id = a.class_enrolment_id
                           where ce.enrolment_id = e.id and a.status in ('present', 'late', 'absent'))`,
    absence_report: sql`select a.id as related_id, a.student_id, a.branch_id, sg.guardian_id
                        from absence_report a join student_guardian sg on sg.student_id = a.student_id`,
    class_session: sql`select cs.id as related_id, ce.student_id, cs.branch_id, sg.guardian_id
                       from class_session cs ${roster(sql`cs.class_id`, sql`cs.starts_at`)}`,
    lesson_report: sql`select lr.id as related_id, ce.student_id, lr.branch_id, sg.guardian_id
                       from lesson_report lr join class_session cs on cs.id = lr.class_session_id
                       ${roster(sql`lr.class_id`, sql`cs.starts_at`)}`,
    exercise: sql`select x.id as related_id, ce.student_id, x.branch_id, sg.guardian_id
                  from exercise x join class_session cs on cs.id = x.class_session_id
                  ${roster(sql`cs.class_id`, sql`cs.starts_at`)}`,
  };
  const [r] = await rows<Pick>(tx, sql`${q[relatedType]} order by ${pref}, 1, 2, 4 limit 1`);
  if (!r) throw new Error(`seed: no ${relatedType} with a linked student`);
  return r;
}

/** As the system actor (not checked at insert): a message with a fixed id. */
function insertMessage(
  id: string,
  type: MessageType,
  p: { related_id: string; student_id: string; branch_id: string; guardian_id: string | null },
  kind: "guardian" | "student" = "guardian",
) {
  // Own occasion, so the seed's messages (occasion '') never collide on the idempotency key.
  return sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                                  related_type, related_id, occasion)
             values (${id}, ${A.id}, ${p.branch_id}, ${type}, ${kind}, ${p.student_id},
                     ${kind === "guardian" ? p.guardian_id : null}, ${MESSAGE_RELATED_TYPE_OF[type]}, ${p.related_id}, 'test0033')`;
}
const msgId = (n: number) => `00000000-0000-4000-8032-${String(n).padStart(12, "0")}`;

type Values = {
  related_ok: boolean;
  center_name: string | null;
  student_name: string | null;
  class_name: string | null;
  branch_name: string | null;
  session_starts_at: string | null;
  previous_starts_at: string | null;
  due_date: string | null;
  absence_from: string | null;
  absence_to: string | null;
  course_name: string | null;
  amount_due_vnd: string | null;
  payment_due_date: string | null;
  sessions_left: number | null;
  portal_account_id: string | null;
};
const values = (tx: Tx, id: string) =>
  rows<Values>(
    tx,
    sql`select related_ok, center_name, student_name, class_name, branch_name,
               to_char(session_starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') as session_starts_at,
               previous_starts_at::text, due_date::text, absence_from::text, absence_to::text, course_name,
               amount_due_vnd::text, payment_due_date::text, sessions_left, portal_account_id
          from app_message_render_values(${id})`,
  );
const nonNull = (v: Values) =>
  Object.entries(v)
    .filter(([k, x]) => k !== "related_ok" && x !== null)
    .map(([k]) => k)
    .sort();

/**
 * The values each type's templates need (catalog.ts), and nothing else. portal_account_id is
 * expected for the link types because the picked recipient is the seed portal account's guardian
 * whenever the seed has such a record (checked separately below).
 */
const NEEDED: Record<MessageType, string[]> = {
  absent_notice: ["center_name", "class_name", "session_starts_at", "student_name"],
  absence_confirmation: ["absence_from", "absence_to", "center_name", "student_name"],
  lesson_report_ready: ["center_name", "class_name", "portal_account_id", "session_starts_at", "student_name"],
  homework_reminder: ["center_name", "class_name", "due_date", "portal_account_id", "student_name"],
  // 0136 (#119): student, course and the portal link; the amount and due date come from the
  // occasion, which this test's 'test0033' does not name (tests/db/payment-reminders.test.ts).
  payment_reminder: ["center_name", "course_name", "portal_account_id", "student_name"],
  overdue_reminder: ["center_name", "course_name", "portal_account_id", "student_name"],
  // sessions_left only for a course sold by sessions (the pick prefers one, checked below).
  renewal_reminder: ["center_name", "course_name", "sessions_left", "student_name"],
  makeup_confirmation: ["branch_name", "center_name", "class_name", "portal_account_id", "session_starts_at", "student_name"],
  makeup_reminder: ["branch_name", "center_name", "class_name", "session_starts_at", "student_name"],
  // 0133 (#139): about a schedule_notice, values from its items; tested in schedule-notices.test.ts.
  schedule_change: [],
  consent_request: ["center_name", "portal_account_id", "student_name"],
  // 0094 (#154): as the make-up reminder; no portal link (a lead's family has no account yet).
  trial_confirmation: ["branch_name", "center_name", "class_name", "session_starts_at", "student_name"],
  // 0135 (#378): about a moved roster place (class_enrolment), values from the new class's first
  // session to come and the old class; tested in class-change-message.test.ts.
  class_change: [],
  // 0187 (#137): the text names the center only; the link is made by the worker (app_zalo_invite_code_create).
  zalo_follow_invite: ["center_name", "student_name"],
  // 0188 (#136): about an absence_conversation; tested in absence-conversations.test.ts.
  absence_follow_up: [],
};
const RENDERED_HERE = MESSAGE_TYPES.filter((t) => NEEDED[t].length > 0);

describe("app_message_render_values (system actor only)", () => {
  it("returns only the values each type needs, read from the related record", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const out: Record<string, { got: Values; want: Record<string, unknown>; portalGuardian: boolean }> = {};
      let n = 0;
      for (const type of RENDERED_HERE) {
        const p = await pick(tx, MESSAGE_RELATED_TYPE_OF[type]);
        // The facts the staff way.
        const [want] = await rows<Record<string, unknown>>(
          tx,
          sql`select (select name from tenant) as center_name,
                     (select full_name from student where id = ${p.student_id}) as student_name,
                     (select name from branch where id = ${p.branch_id}) as branch_name,
                     (select to_char(cs.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') from class_session cs
                       where cs.id = coalesce((select id from class_session where id = ${p.related_id}),
                                              (select class_session_id from lesson_report where id = ${p.related_id}))) as session_starts_at,
                     (select c.name from class c join class_session cs on cs.class_id = c.id
                       where cs.id = coalesce((select id from class_session where id = ${p.related_id}),
                                              (select class_session_id from lesson_report where id = ${p.related_id}),
                                              (select class_session_id from exercise where id = ${p.related_id}))) as class_name,
                     (select due_date::text from exercise where id = ${p.related_id}) as due_date,
                     (select from_date::text from absence_report where id = ${p.related_id}) as absence_from,
                     (select to_date::text from absence_report where id = ${p.related_id}) as absence_to,
                     (select c.name from course c join enrolment e on e.course_id = c.id where e.id = ${p.related_id}) as course_name,
                     (select e.sessions_purchased - (select count(*)::int from attendance a
                                                       join class_enrolment ce on ce.id = a.class_enrolment_id
                                                      where ce.enrolment_id = e.id and a.status <> 'excused')
                        from enrolment e where e.id = ${p.related_id}) as sessions_left`,
        );
        const id = msgId(++n);
        await setRequestContext(tx, system());
        await tx.execute(insertMessage(id, type, p));
        const [got] = await values(tx, id);
        await setRequestContext(tx, staff("owner"));
        out[type] = { got, want, portalGuardian: p.guardian_id === portal.guardianId };
      }
      return out;
    });
    for (const type of RENDERED_HERE) {
      const { got, want, portalGuardian } = r[type];
      expect(got.related_ok, type).toBe(true);
      const needed = NEEDED[type].filter((k) => k !== "portal_account_id" || portalGuardian);
      expect(nonNull(got), type).toEqual(needed);
      for (const k of needed) {
        if (k === "portal_account_id") expect(got[k], type).toBe(portal.id);
        else expect(got[k as keyof Values], `${type}.${k}`).toEqual(want[k]);
      }
    }
    // The seed portal guardian has a child with a class session, so the link case is exercised.
    expect(r.consent_request.portalGuardian).toBe(true);
  });

  it("sessions left: purchased (else the course's length) minus present, late and absent; an excused absence is not used; none for months", async () => {
    // On the owner connection: the app role may not change sessions_purchased, which the case varies.
    const ownerDb = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const p = await pick(tx, "enrolment");
      const read = async (id: string) => {
        await setRequestContext(tx, system());
        const v = (await values(tx, id))[0];
        await setRequestContext(tx, staff("owner"));
        return v;
      };
      const [{ purchased, used }] = await rows<{ purchased: number; used: number }>(
        tx,
        sql`select e.sessions_purchased as purchased,
                   (select count(*)::int from attendance a join class_enrolment ce on ce.id = a.class_enrolment_id
                     where ce.enrolment_id = e.id and a.status in ('present', 'late', 'absent')) as used
              from enrolment e where e.id = ${p.related_id}`,
      );
      await setRequestContext(tx, system());
      await tx.execute(insertMessage(msgId(800), "renewal_reminder", p));
      const before = (await read(msgId(800))).sessions_left;
      // One used session becomes an excused absence: one more left.
      await tx.execute(
        sql`update attendance set status = 'excused'
             where (class_session_id, student_id) = (
               select a.class_session_id, a.student_id from attendance a join class_enrolment ce on ce.id = a.class_enrolment_id
                where ce.enrolment_id = ${p.related_id} and a.status in ('present', 'late', 'absent')
                order by a.class_session_id limit 1)`,
      );
      const excused = (await read(msgId(800))).sessions_left;
      // Fewer sessions purchased than used: never below 0.
      await tx.execute(sql`update enrolment set sessions_purchased = 1 where id = ${p.related_id}`);
      const floor = (await read(msgId(800))).sessions_left;
      // No sessions purchased on the enrolment: the course's length (0132's rule, through
      // app_enrolment_sessions_left since 0137, #422 item 3).
      await tx.execute(sql`update enrolment set sessions_purchased = null where id = ${p.related_id}`);
      const [{ length }] = await rows<{ length: number }>(
        tx,
        sql`select c.session_count as length from enrolment e join course c on c.id = e.course_id where e.id = ${p.related_id}`,
      );
      const fallback = (await read(msgId(800))).sessions_left;
      // A course sold by months: no count, the worker records value_missing.
      const [m] = await rows<{ related_id: string; student_id: string; branch_id: string; guardian_id: string | null }>(
        tx,
        sql`select e.id as related_id, e.student_id, e.branch_id, null::uuid as guardian_id
              from enrolment e join course c on c.id = e.course_id where c.billing_unit = 'months' order by e.id limit 1`,
      );
      await setRequestContext(tx, system());
      await tx.execute(insertMessage(msgId(801), "renewal_reminder", m, "student"));
      const months = await read(msgId(801));
      return { purchased, used, before, excused, floor, length, fallback, months: [months.sessions_left, months.course_name !== null] };
    }, ownerDb.db).finally(() => ownerDb.close());
    expect(r.months).toEqual([null, true]);
    expect(r.length).toBeGreaterThan(0);
    expect(r.fallback).toBe(Math.max(0, r.length - (r.used - 1)));
    expect(r.used).toBeGreaterThan(0);
    expect(r.before).toBe(Math.max(0, r.purchased - r.used));
    expect(r.excused).toBe(Math.max(0, r.purchased - r.used + 1));
    expect(r.floor).toBe(Math.max(0, 1 - (r.used - 1)));
  });

  it("related_ok is false and every value NULL when the record is not the student's, not in the branch, or gone", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const out: { type: string; how: string; got: Values[] }[] = [];
      let n = 100;
      // schedule_change (about a schedule_notice since 0133): schedule-notices.test.ts; class_change
      // (about a moved place since 0135): class-change-message.test.ts.
      for (const type of RENDERED_HERE) {
        const p = await pick(tx, MESSAGE_RELATED_TYPE_OF[type]);
        const otherBranch = A.branches.map((b) => b.id).find((b) => b !== p.branch_id)!;
        // A student of the record's branch who does not own it (for class records: not on the
        // class roster), as a student recipient (no link needed).
        const [other] = await rows<{ id: string }>(
          tx,
          sql`select s.id from student s
               where s.branch_id = ${p.branch_id} and s.id <> ${p.student_id}
                 and not exists (select 1 from class_enrolment ce
                                  where ce.student_id = s.id and ce.class_id in (
                                    select class_id from class_session where id = ${p.related_id}
                                    union select class_id from lesson_report where id = ${p.related_id}
                                    union select cs.class_id from exercise x join class_session cs on cs.id = x.class_session_id
                                     where x.id = ${p.related_id}))
               order by s.id limit 1`,
        );
        // The same student with an enrolment in the other branch, so the recipient check holds there.
        const [elsewhere] = await rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from enrolment where student_id = ${p.student_id} and branch_id = ${otherBranch}`,
        );
        await setRequestContext(tx, system());
        const cases: [string, Parameters<typeof insertMessage>[2], "guardian" | "student"][] = [
          ["other student", { ...p, student_id: other.id, guardian_id: null }, "student"],
          ["made-up id", { ...p, related_id: MADE_UP_ID }, "guardian"],
        ];
        if (elsewhere.n > 0) cases.push(["other branch", { ...p, branch_id: otherBranch }, "guardian"]);
        for (const [how, q, kind] of cases) {
          // consent_request and zalo_follow_invite about a student are always the student themselves; "other
          // student" needs a guardian recipient there (CHECK), so it is covered by the made-up id.
          if ((type === "consent_request" || type === "zalo_follow_invite") && kind === "student") continue;
          const id = msgId(++n);
          await tx.execute(insertMessage(id, type, q, kind));
          out.push({ type, how, got: await values(tx, id) });
        }
        await setRequestContext(tx, staff("owner"));
      }
      return out;
    });
    // consent_request and zalo_follow_invite have a guardian case only.
    expect(r.length).toBeGreaterThanOrEqual(RENDERED_HERE.length * 2 - 2);
    for (const { type, how, got } of r) {
      expect(got.length, `${type}: ${how}`).toBe(1);
      expect(got[0].related_ok, `${type}: ${how}`).toBe(false);
      expect(nonNull(got[0]), `${type}: ${how}`).toEqual([]);
    }
  });

  it("re-checks at render time: a student who left the class roster no longer matches", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const p = await pick(tx, "class_session");
      await setRequestContext(tx, system());
      await tx.execute(insertMessage(msgId(200), "absent_notice", p));
      const before = (await values(tx, msgId(200)))[0].related_ok;
      await setRequestContext(tx, staff("owner"));
      // Attendance refers to roster rows; drop it with the roster rows inside the rolled-back test.
      await tx.execute(sql`delete from attendance where student_id = ${p.student_id}`);
      await tx.execute(sql`delete from class_enrolment where student_id = ${p.student_id}`);
      await setRequestContext(tx, system());
      return { before, after: (await values(tx, msgId(200)))[0] };
    });
    expect(r.before).toBe(true);
    expect(r.after.related_ok).toBe(false);
    expect(nonNull(r.after)).toEqual([]);
  });

  it("holds only while the student was on the roster on the session's day (joined_on, left_on)", async () => {
    const cases = [
      ["absent_notice", "class_session"],
      ["lesson_report_ready", "lesson_report"],
      ["homework_reminder", "exercise"],
    ] as const;
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const out: Record<string, boolean[]> = {};
      let n = 250;
      for (const [type, relatedType] of cases) {
        const p = await pick(tx, relatedType);
        const id = msgId(++n);
        await setRequestContext(tx, system());
        await tx.execute(insertMessage(id, type, p));
        const seen = [(await values(tx, id))[0].related_ok];
        await setRequestContext(tx, staff("owner"));
        // The session's local date and the roster row(s) of the student in its class.
        const day = sql`(select (cs.starts_at at time zone t.time_zone)::date
                           from class_session cs join tenant t on t.id = cs.tenant_id
                          where cs.id = coalesce((select id from class_session where id = ${p.related_id}),
                                                 (select class_session_id from lesson_report where id = ${p.related_id}),
                                                 (select class_session_id from exercise where id = ${p.related_id})))`;
        const rosterRows = sql`student_id = ${p.student_id} and class_id = (
                                 select class_id from class_session where id = coalesce(
                                   (select id from class_session where id = ${p.related_id}),
                                   (select class_session_id from lesson_report where id = ${p.related_id}),
                                   (select class_session_id from exercise where id = ${p.related_id})))`;
        // Left the class the day before the session.
        await tx.execute(sql`update class_enrolment set joined_on = least(joined_on, ${day} - 1), left_on = ${day} - 1
                              where ${rosterRows}`);
        await setRequestContext(tx, system());
        seen.push((await values(tx, id))[0].related_ok);
        await setRequestContext(tx, staff("owner"));
        // Left on the session's day: still on the roster that day.
        await tx.execute(sql`update class_enrolment set left_on = ${day} where ${rosterRows}`);
        await setRequestContext(tx, system());
        seen.push((await values(tx, id))[0].related_ok);
        await setRequestContext(tx, staff("owner"));
        // Joined the day after the session.
        await tx.execute(sql`update class_enrolment set left_on = null, joined_on = ${day} + 1 where ${rosterRows}`);
        await setRequestContext(tx, system());
        seen.push((await values(tx, id))[0].related_ok);
        await setRequestContext(tx, staff("owner"));
        out[type] = seen;
      }
      return out;
    });
    for (const [type] of cases) expect(r[type], type).toEqual([true, false, true, false]);
  });

  it("returns no row for a final message", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const p = await pick(tx, "class_session");
      await setRequestContext(tx, system());
      await tx.execute(insertMessage(msgId(270), "absent_notice", p));
      const before = (await values(tx, msgId(270))).length;
      await tx.execute(sql`update message set status = 'failed', last_error_code = 'send_failed' where id = ${msgId(270)}`);
      return { before, after: (await values(tx, msgId(270))).length };
    });
    expect(r).toEqual({ before: 1, after: 0 });
  });

  it("gives the portal account only while it is active, holds its holder's phone and sees the student", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const studentId = portal.studentIds[0];
      const branchId = (await rows<{ b: string }>(tx, sql`select branch_id as b from student where id = ${studentId}`))[0].b;
      const p = { related_id: studentId, student_id: studentId, branch_id: branchId, guardian_id: portal.guardianId };
      await setRequestContext(tx, system());
      await tx.execute(insertMessage(msgId(300), "consent_request", p));
      const read = async () => {
        await setRequestContext(tx, system());
        const v = (await values(tx, msgId(300)))[0].portal_account_id;
        await setRequestContext(tx, staff("owner"));
        return v;
      };
      const out: Record<string, string | null> = { active: await read() };
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${portal.id}`);
      out.disabled = await read();
      await tx.execute(sql`update portal_account set status = 'active' where id = ${portal.id}`);
      await tx.execute(sql`update guardian set phone = '0900000032' where id = ${portal.guardianId}`);
      out.phoneChanged = await read();
      await tx.execute(sql`update guardian set phone = ${portal.phone} where id = ${portal.guardianId}`);
      out.restored = await read();
      // A student who left is not one of the account's eligible students (ADR 0010).
      await tx.execute(sql`update student set status = 'left' where id = ${studentId}`);
      out.studentLeft = await read();
      return out;
    });
    expect(r).toEqual({ active: portal.id, disabled: null, phoneChanged: null, restored: portal.id, studentLeft: null });
  });

  it("gives the portal account only to the types whose text carries a link", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      // Link the portal account's guardian to a roster student (the seed's portal children have
      // no class), so the same recipient gets a session message with and without a link.
      const p = await pick(tx, "class_session");
      await tx.execute(
        sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
            values (${A.id}, ${p.student_id}, ${portal.guardianId}, 'other') on conflict do nothing`,
      );
      const q = { ...p, guardian_id: portal.guardianId };
      await setRequestContext(tx, system());
      const out: Record<string, string | null> = {};
      let n = 600;
      // schedule_change (also a link type) is about a schedule_notice since 0133: schedule-notices.test.ts.
      for (const type of ["absent_notice", "makeup_reminder", "makeup_confirmation"] as const) {
        const id = msgId(++n);
        await tx.execute(insertMessage(id, type, q));
        out[type] = (await values(tx, id))[0].portal_account_id;
      }
      // A student recipient: the student's own account, of which the seed has none.
      await tx.execute(insertMessage(msgId(610), "makeup_confirmation", q, "student"));
      out.studentRecipient = (await values(tx, msgId(610)))[0].portal_account_id;
      return out;
    });
    expect(r).toEqual({
      absent_notice: null,
      makeup_reminder: null,
      makeup_confirmation: portal.id,
      studentRecipient: null,
    });
  });

  it("refuses every other actor, and finds nothing of another tenant", async () => {
    const id = sentMessageSeedId(A);
    for (const c of [staff("owner"), staff("branch_manager"), staff("teacher"), staff("accountant"), anonymousContext(A.id)]) {
      for (const fn of [sql`app_message_render_values`, sql`app_message_family_guardians`]) {
        const e = await pgError(inRolledBack(c, (tx) => tx.execute(sql`select * from ${fn}(${id})`)));
        expect(e.code, c.role ?? "anonymous").toBe("42501");
      }
    }
    const other = await withTenant(
      system(B),
      async (tx) => ({
        values: (await rows(tx, sql`select * from app_message_render_values(${id})`)).length,
        guardians: (await rows(tx, sql`select * from app_message_family_guardians(${id})`)).length,
      }),
      app.db,
    );
    expect(other).toEqual({ values: 0, guardians: 0 });
  });

  it("does not widen what the app role reads as the system actor", async () => {
    for (const table of ["lesson_report", "exercise", "attendance", "portal_account", "portal_account_student", "absence_report", "student"]) {
      const [x] = await withTenant(system(), (tx) => rows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)}`), app.db);
      expect(x.n, table).toBe(0);
    }
  });
});

describe("fan-out of student-kind requests (ADR 0011 §3a)", () => {
  /** A session of the seed teacher with a roster student who has linked guardians. */
  async function teacherCase(tx: Tx) {
    const [p] = await rows<Pick & { guardians: string[] }>(
      tx,
      sql`select cs.id as related_id, ce.student_id, cs.branch_id, min(sg.guardian_id::text) as guardian_id,
                 array_agg(sg.guardian_id order by sg.is_primary desc, sg.guardian_id) as guardians
            from class_session cs
            join teacher t on t.id in (cs.teacher_id, cs.substitute_teacher_id) and t.app_user_id = ${userOf("teacher").id}
            join tenant tn on tn.id = cs.tenant_id
            join class_enrolment ce on ce.class_id = cs.class_id
             and ce.joined_on <= (cs.starts_at at time zone tn.time_zone)::date
             and (ce.left_on is null or ce.left_on >= (cs.starts_at at time zone tn.time_zone)::date)
            join student s on s.id = ce.student_id and s.branch_id = cs.branch_id
            join student_guardian sg on sg.student_id = ce.student_id
           where not exists (select 1 from message m where m.related_id = cs.id)
           group by 1, 2, 3 order by count(*) desc, 1, 2 limit 1`,
    );
    if (!p) throw new Error("seed: no teacher session with a linked roster student");
    return p;
  }
  /** The teacher's request, as slice code enqueues it (student recipient, no params). */
  const teacherRequest = (p: Pick) =>
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by)
        values (${A.id}, ${p.branch_id}, 'absent_notice', 'student', ${p.student_id}, 'class_session', ${p.related_id},
                ${userOf("teacher").id})
        on conflict do nothing`;
  /** The worker's fan-out, as #80 implements it: one guardian row each, then `forwarded`. */
  const fanOut = (id: string) =>
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type,
                             related_id, occasion, params, send_after, requested_by)
        select m.tenant_id, m.branch_id, m.message_type, 'guardian', m.student_id, f.guardian_id, m.related_type,
               m.related_id, m.occasion, m.params, m.send_after, m.requested_by
          from message m cross join app_message_family_guardians(m.id) f
         where m.id = ${id}
        on conflict do nothing`;
  const guardiansOf = (tx: Tx, id: string) =>
    rows<{ guardian_id: string }>(tx, sql`select guardian_id from app_message_family_guardians(${id})`).then((x) =>
      x.map((g) => g.guardian_id),
    );

  it("a teacher's absent notice reaches every linked guardian; the request ends `forwarded`", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const p = await teacherCase(tx);
      await setRequestContext(tx, staff("teacher"));
      await tx.execute(teacherRequest(p));
      await setRequestContext(tx, system());
      const [{ id }] = await rows<{ id: string }>(
        tx,
        sql`select id from message where recipient_kind = 'student' and student_id = ${p.student_id}
              and related_id = ${p.related_id} and message_type = 'absent_notice'`,
      );
      const targets = await guardiansOf(tx, id);
      await tx.execute(fanOut(id));
      await tx.execute(fanOut(id)); // a retried job: the idempotency key keeps one row each
      await tx.execute(sql`update message set status = 'forwarded' where id = ${id}`);
      const children = await rows<{ guardian_id: string; status: string; requested_by: string; branch_id: string }>(
        tx,
        sql`select guardian_id, status, requested_by, branch_id from message
             where recipient_kind = 'guardian' and student_id = ${p.student_id} and related_id = ${p.related_id}
               and message_type = 'absent_notice' order by guardian_id`,
      );
      const final = await failsInSavepoint(tx, sql`update message set status = 'queued' where id = ${id}`);
      const afterwards = await guardiansOf(tx, id);
      return { p, targets, children, final, afterwards };
    });
    expect(r.targets).toEqual(r.p.guardians);
    expect(r.children.map((c) => c.guardian_id).sort()).toEqual([...r.p.guardians].sort());
    for (const c of r.children) {
      expect(c).toMatchObject({ status: "queued", requested_by: userOf("teacher").id, branch_id: r.p.branch_id });
    }
    expect(r.final.message).toMatch(/is final \(forwarded\)/);
    expect(r.afterwards).toEqual([]);
  });

  it("follows the student's choice, the links and the branch; never fans out a guardian row or a mismatch", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const p = await teacherCase(tx);
      await setRequestContext(tx, system());
      await tx.execute(insertMessage(msgId(400), "absent_notice", p, "student"));
      await tx.execute(insertMessage(msgId(401), "absent_notice", p, "guardian"));
      await tx.execute(insertMessage(msgId(402), "absent_notice", { ...p, related_id: MADE_UP_ID }, "student"));
      const out: Record<string, string[]> = {
        parent: await guardiansOf(tx, msgId(400)),
        guardianRow: await guardiansOf(tx, msgId(401)),
        mismatch: await guardiansOf(tx, msgId(402)),
        unknown: await guardiansOf(tx, MADE_UP_ID),
      };
      const as = async (key: string, change: ReturnType<typeof sql>) => {
        await setRequestContext(tx, staff("owner"));
        await tx.execute(change);
        await setRequestContext(tx, system());
        out[key] = await guardiansOf(tx, msgId(400));
      };
      await as("student", sql`update student set message_recipient = 'student' where id = ${p.student_id}`);
      await as("both", sql`update student set message_recipient = 'both' where id = ${p.student_id}`);
      await as(
        "unlinked",
        sql`delete from student_guardian where student_id = ${p.student_id} and guardian_id = ${p.guardians[0]}`,
      );
      const otherBranch = A.branches.map((b) => b.id).find((b) => b !== p.branch_id)!;
      const [{ n }] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from enrolment where student_id = ${p.student_id} and branch_id = ${p.branch_id}`,
      );
      if (n === 0) await as("moved", sql`update student set branch_id = ${otherBranch} where id = ${p.student_id}`);
      return { p, out, enrolledInBranch: n > 0 };
    });
    expect(r.out.parent).toEqual(r.p.guardians);
    expect(r.out.guardianRow).toEqual([]);
    expect(r.out.mismatch).toEqual([]);
    expect(r.out.unknown).toEqual([]);
    expect(r.out.student).toEqual([]);
    expect(r.out.both).toEqual(r.p.guardians);
    expect(r.out.unlinked).toEqual(r.p.guardians.slice(1));
    // A roster student has an enrolment in the class's branch, which keeps them in it.
    if (!r.enrolledInBranch) expect(r.out.moved).toEqual([]);
  });

  it("`forwarded` is final and only for a student-kind row on which nothing was attempted", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      const p = await teacherCase(tx);
      await setRequestContext(tx, system());
      await tx.execute(insertMessage(msgId(500), "absent_notice", p, "guardian"));
      await tx.execute(insertMessage(msgId(501), "absent_notice", p, "student"));
      return {
        guardian: await failsInSavepoint(tx, sql`update message set status = 'forwarded' where id = ${msgId(500)}`),
        rendered: await failsInSavepoint(
          tx,
          sql`update message set status = 'forwarded', rendered_text = 'x' where id = ${msgId(501)}`,
        ),
        attempted: await failsInSavepoint(
          tx,
          sql`update message set status = 'forwarded', attempts = 1 where id = ${msgId(501)}`,
        ),
      };
    });
    for (const e of Object.values(r)) expect(e.message).toMatch(/message_forwarded_check/);
    expect(MESSAGE_FINAL_STATUSES).toContain("forwarded");
  });

  it("`value_missing` is a stored error code", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      await tx.execute(sql`update message set status = 'failed', last_error_code = 'value_missing'
                            where id = (select id from message where status = 'queued' limit 1)`);
      return rows<{ n: number }>(tx, sql`select count(*)::int as n from message where last_error_code = 'value_missing'`);
    });
    expect(r[0].n).toBe(1);
  });
});

describe("rollback of 0033", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0033_message_render.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0033_message_render.sql"), "utf8");
  // 0037 (#97, #98) redefines message_guard, the CHECKs and two of these functions: rolled back
  // first and re-applied last, as `pnpm db:rollback` would.
  const up37 = readFileSync(path.join(DIR, "0037_absence_portal_notice_cancel.sql"), "utf8");
  const down37 = readFileSync(path.join(DIR, "down", "0037_absence_portal_notice_cancel.sql"), "utf8");
  // 0045 (#230) redefines message_guard and the error-code CHECK: rolled back before 0037.
  const up45 = readFileSync(path.join(DIR, "0045_message_queue_followups.sql"), "utf8");
  const down45 = readFileSync(path.join(DIR, "down", "0045_message_queue_followups.sql"), "utf8");
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace
                         and proname in ('app_message_render_values', 'app_message_family_guardians',
                                         'app_message_related_holds')) as fns,
                      (select string_agg(tablename || '.' || policyname || ':' || array_to_string(roles, ',') || ':' || qual,
                                         ' ' order by tablename, policyname)
                         from pg_policies where schemaname = 'public'
                          and tablename in ('lesson_report', 'exercise', 'attendance', 'portal_account')) as pols,
                      (select string_agg(conname || ':' || pg_get_constraintdef(oid), ' ' order by conname)
                         from pg_constraint where conrelid = 'message'::regclass and contype = 'c') as checks,
                      (select md5(prosrc) from pg_proc where proname = 'message_guard') as guard,
                      (select relforcerowsecurity from pg_class where oid = 'message'::regclass) as forced`
    )[0] as { fns: number; pols: string; checks: string; guard: string; forced: boolean };
  class Done extends Error {}

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: Awaited<ReturnType<typeof state>>[] = [];
    try {
      await owner.begin(async (tx) => {
        seen.push(await state(tx));
        // 0094 (#154) redefines app_message_render_values and the message CHECKs, and 0096 (#131)
        // message_guard and the message CHECKs: ROLLBACK_0094 rolls back 0096 then 0094 first, and
        // REAPPLY_0094 re-applies both last.
        await dropAuditRowsOutside(tx, [DOWN_0096, DOWN_0094, down45, down37, downSql]);
        await dropMessagesRefusedByRollback(tx); // messages other files committed with newer codes make the downs refuse
        await tx.unsafe(ROLLBACK_0094);
        await tx.unsafe(down45);
        await tx.unsafe(down37);
        await tx.unsafe(downSql);
        seen.push(await state(tx));
        await tx.unsafe(upSql);
        await tx.unsafe(up37);
        await tx.unsafe(up45);
        await tx.unsafe(REAPPLY_0094);
        seen.push(await state(tx));
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    }
    expect(seen.map((s) => s.fns)).toEqual([3, 0, 3]);
    expect(seen[1].pols).toContain("portal_account.restricted_portal_identity:public:");
    expect(seen[1].pols).not.toContain("portal_account_owner_select");
    expect(seen[1].pols).not.toContain("system");
    expect(seen[1].checks).not.toContain("forwarded");
    expect(seen[1].checks).not.toContain("value_missing");
    expect(seen[1].guard).not.toBe(seen[0].guard);
    expect(seen.map((s) => s.forced)).toEqual([true, true, true]);
    expect(seen[2]).toEqual(seen[0]);
  });

  it("refuses while a message is forwarded, on the real rollback path (owner role, no app context)", async () => {
    const ctx = contextSettings(system());
    const err = await pgError(
      owner.begin(async (tx) => {
        // Make a forwarded message under the system context of tenant A ...
        for (const [k, v] of Object.entries(ctx)) await tx`select set_config(${k}, ${v}, true)`;
        await tx`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, related_type,
                                      related_id, occasion)
                 select ${msgId(700)}, tenant_id, branch_id, message_type, 'student', student_id, related_type,
                        related_id, 'test0033'
                   from message where id = ${sentMessageSeedId(A)}`;
        await tx`update message set status = 'forwarded' where id = ${msgId(700)}`;
        // ... then drop the context, as scripts/db/rollback.mts runs: no app.* settings at all.
        for (const k of Object.keys(ctx)) await tx`select set_config(${k}, '', true)`;
        const [seen] = await tx<{ tenant: string | null; n: number }[]>`
          select app_current_tenant_id() as tenant, (select count(*)::int from message) as n`;
        expect(seen).toEqual({ tenant: null, n: 0 }); // FORCE RLS hides every row from this session
        await tx.unsafe(downSql);
        throw new Error("the rollback went through");
      }),
    );
    expect(err.message).toMatch(/cannot roll back 0033_message_render/);
    const [forced] = await owner<{ f: boolean }[]>`select relforcerowsecurity as f from pg_class where oid = 'message'::regclass`;
    expect(forced.f).toBe(true);
  });
});
