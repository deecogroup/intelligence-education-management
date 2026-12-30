// Absence reports from Zalo messages (issue #136, migration 0187, ADR 0030) as the APP role: the parent's children,
// recording a report with its confirmation, the refusals, tenant isolation, who a question and a confirmation go to,
// when they are no longer due, and the rollback. Every case is rolled back.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0187, ROLLBACK_0187 } from "./rollback-0187";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const staff = (role: StaffRole): RequestContext => ({
  tenantId: A.id,
  userId: A.users.find((u) => u.role === role)!.id,
  role,
  branchIds: A.branches.map((b) => b.id),
});
const MADE_UP = "00000000-0000-4000-8000-0000000f0187";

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

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
class Rollback extends Error {}
async function scenario(fn: (tx: Tx) => Promise<void>, db: Db = app.db): Promise<void> {
  await db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
}
/** The Postgres error code and constraint of a statement in a savepoint, or null when it passed. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<[string, string | undefined] | null> {
  try {
    await tx.transaction((sp) => sp.execute(q));
    return null;
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause;
    return [String(c?.code), c?.constraint_name];
  }
}

type Family = {
  /** The parent who writes, and the other parent of `an`. */
  guardian: string;
  other: string;
  /** Enrolled, on the class roster; and a sibling who left the center. */
  an: string;
  left: string;
  /** A classmate of another family. */
  stranger: string;
  branch: string;
  classId: string;
  today: string;
  sToday: string;
  s1: string;
  s3: string;
  roster: string;
};
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let no = 0;

/** A family with sessions today (begun), in 1 and in 3 days. Leaves the system context. */
async function family(tx: Tx): Promise<Family> {
  await setRequestContext(tx, staff("owner"));
  const id = async (q: ReturnType<typeof sql>) => (await rows<{ id: string }>(tx, q))[0].id;
  const [{ today, tz }] = await rows<{ today: string; tz: string }>(tx, sql`select (now() at time zone time_zone)::date::text as today, time_zone as tz from tenant`);
  const course = A.records.courses[0].id;
  const [{ branch }] = await rows<{ branch: string }>(tx, sql`select branch_id as branch from course_branch where course_id = ${course} order by 1 limit 1`);
  const tag = `AC-${++no}-${randomUUID().slice(0, 6)}`;
  const classId = await id(sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
                               values (${A.id}, ${branch}, ${course}, ${tag}, ${`Lớp ${tag} (Mẫu)`}, '2020-01-01', 12, 'open') returning id`);
  const student = (name: string, status: string) =>
    id(sql`insert into student (tenant_id, branch_id, student_code, status, full_name, leaving_reason)
           values (${A.id}, ${branch}, ${`AC-${randomUUID().slice(0, 8)}`}, ${status}, ${name}, ${status === "left" ? "other" : null}) returning id`);
  const [an, left, stranger] = [await student("Nguyễn Văn An (Mẫu)", "enrolled"), await student("Nguyễn Thị Bình (Mẫu)", "left"), await student("Lê Văn Cường (Mẫu)", "enrolled")];
  let roster = "";
  for (const s of [stranger, an]) {
    const e = await id(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${branch}, ${s}, ${course}, '2020-01-01') returning id`);
    roster = await id(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${A.id}, ${branch}, ${classId}, ${e}, ${s}, '2020-01-01') returning id`);
  }
  const parent = () => id(sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh (Mẫu)', ${`0000${randomInt(100_000, 999_999)}`}) returning id`);
  const [guardian, other] = [await parent(), await parent()];
  for (const [s, g] of [[an, guardian], [an, other], [left, guardian]]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${g}, 'mother')`);
  }
  const session = (seq: number, starts: ReturnType<typeof sql>) =>
    id(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
           select ${A.id}, ${branch}, ${classId}, ${seq}, x.at, x.at + interval '90 minutes', 'scheduled' from (select ${starts} as at) x returning id`);
  const at10 = (n: number) => sql`(${addDays(today, n)}::date + time '10:00') at time zone ${tz}`;
  const sToday = await session(1, sql`greatest((${today}::date + time '00:00') at time zone ${tz}, now() - interval '1 minute')`);
  const [s1, s3] = [await session(2, at10(1)), await session(3, at10(3))];
  await setRequestContext(tx, system());
  return { guardian, other, an, left, stranger, branch, classId, today, sToday, s1, s3, roster };
}

async function conversation(tx: Tx, guardian: string, state = "collecting", student: string | null = null): Promise<string> {
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into absence_conversation (tenant_id, guardian_id, channel, state, student_id, review_due_at, review_reason)
        values (${A.id}, ${guardian}, 'zalo', ${state}, ${student}, now() + interval '1 day', ${state === "needs_review" ? "no_answer" : null}) returning id`,
  );
  return r.id;
}
type Recorded = { outcome: string; absence_report_id: string | null; branch_id: string | null; class_session_ids: string[]; message_id: string | null };
const recordSql = (conv: string, student: string, from: string, to: string, reason = "Ốm (mẫu)") =>
  sql`select * from app_absence_conversation_record(${conv}, ${student}, ${from}::date, ${to}::date, ${reason})`;
const record = async (tx: Tx, conv: string, student: string, from: string, to = from) => (await rows<Recorded>(tx, recordSql(conv, student, from, to)))[0];

async function followUp(tx: Tx, f: Family, conv: string, over: { guardian?: string; student?: string; occasion?: string } = {}): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion, params)
                       values (${id}, ${A.id}, ${f.branch}, 'absence_follow_up', 'guardian', ${over.student ?? f.an}, ${over.guardian ?? f.guardian},
                               'absence_conversation', ${conv}, ${over.occasion ?? "q1"}, '{"thong_tin_thieu": "lý do"}')`);
  return id;
}
/** What the worker reads before it sends. */
async function worker(tx: Tx, message: string) {
  const [v] = await rows<{ related_ok: boolean; cancelled: boolean | null }>(tx, sql`select related_ok, cancelled from app_message_render_values(${message})`);
  const [r] = await rows<{ allowed: boolean; phone: string | null }>(tx, sql`select recipient_allowed as allowed, phone from app_message_recipient(${message})`);
  return { ok: v.related_ok, cancelled: v.cancelled, allowed: r.allowed, phone: r.phone !== null };
}

describe("app_absence_candidates (0187)", () => {
  it("lists the parent's enrolled children with their sessions from today and only granted consent", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      type C = { student_id: string; branch_id: string; full_name: string; m: boolean; d: boolean; n: number; first: boolean };
      const read = (days = 31) =>
        rows<C>(tx, sql`select student_id, branch_id, full_name, messages_consent as m, data_use_consent as d, cardinality(session_starts) as n,
                               session_starts[1] <= now() as first from app_absence_candidates(${f.guardian}, ${days})`);
      expect(await read()).toEqual([{ student_id: f.an, branch_id: f.branch, full_name: "Nguyễn Văn An (Mẫu)", m: false, d: false, n: 3, first: true }]);
      expect((await read(1))[0].n).toBe(2);
      await setRequestContext(tx, staff("owner"));
      const consent = (decision: string, ago: string) =>
        tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id, note, occurred_at)
                       select ${A.id}, ${f.an}, ${f.guardian}, s, ${decision}, 'staff', 'test', ${staff("owner").userId}, ${decision === "withdrawn" ? "Theo yêu cầu (mẫu)" : null}, now() - ${ago}::interval from unnest(array['messages', 'data_use']) s`);
      await consent("granted", "2 hours");
      await setRequestContext(tx, system());
      expect((await read())[0]).toMatchObject({ m: true, d: true });
      await setRequestContext(tx, staff("owner"));
      await consent("withdrawn", "1 hour");
      await setRequestContext(tx, system());
      expect((await read())[0]).toMatchObject({ m: false, d: false });
      expect(await attempt(tx, sql`select * from app_absence_candidates(${f.guardian}, 93)`)).toEqual(["22023", undefined]);
    }));

  it("is for the system actor of the parent's center only", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian);
      for (const c of [...STAFF_ROLES.map(staff), anonymousContext(A.id)]) {
        await setRequestContext(tx, c);
        const who = c.role ?? "anonymous";
        expect((await attempt(tx, sql`select * from app_absence_candidates(${f.guardian})`))?.[0], who).toBe("42501");
        expect((await attempt(tx, recordSql(conv, f.an, f.today, f.today)))?.[0], who).toBe("42501");
      }
      await setRequestContext(tx, system(B));
      expect(await rows(tx, sql`select * from app_absence_candidates(${f.guardian})`)).toEqual([]);
      expect((await record(tx, conv, f.an, addDays(f.today, 1))).outcome).toBe("not_open");
    }));
});

describe("app_absence_conversation_record (0187)", () => {
  it("records a Zalo report, closes the conversation and files one confirmation to the parent who wrote", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian, "awaiting_reply");
      const r = await record(tx, conv, f.an, addDays(f.today, 1), addDays(f.today, 3));
      expect(r).toMatchObject({ outcome: "recorded", branch_id: f.branch, class_session_ids: [f.s1, f.s3] });
      expect(await rows(tx, sql`select state, student_id, absence_report_id, review_due_at, closed_at is not null as closed, resolved_by from absence_conversation where id = ${conv}`)).toEqual([
        { state: "completed", student_id: f.an, absence_report_id: r.absence_report_id, review_due_at: null, closed: true, resolved_by: null },
      ]);
      const messages = sql`select id, recipient_kind, guardian_id, student_id, status, params from message where related_id = ${r.absence_report_id}`;
      expect(await rows(tx, messages)).toEqual([{ id: r.message_id, recipient_kind: "guardian", guardian_id: f.guardian, student_id: f.an, status: "queued", params: {} }]);
      expect(await worker(tx, r.message_id!)).toEqual({ ok: true, cancelled: false, allowed: true, phone: true });
      expect((await record(tx, conv, f.an, addDays(f.today, 1))).outcome, "closed").toBe("not_open");
      // The same parent again, inside the recorded days: no second report and no second confirmation.
      const again = await record(tx, await conversation(tx, f.guardian), f.an, addDays(f.today, 3));
      expect(again).toMatchObject({ outcome: "already_recorded", absence_report_id: r.absence_report_id, message_id: null });
      // The other parent gets their own confirmation of the same report.
      const second = await record(tx, await conversation(tx, f.other), f.an, addDays(f.today, 1), addDays(f.today, 3));
      expect(second).toMatchObject({ outcome: "already_recorded", absence_report_id: r.absence_report_id });
      expect(second.message_id).not.toBeNull();
      await setRequestContext(tx, staff("owner"));
      expect(await rows(tx, sql`select source, status, reason, original_message, recorded_by, class_session_id from absence_report where student_id = ${f.an}`)).toEqual([
        { source: "zalo", status: "recorded", reason: "Ốm (mẫu)", original_message: null, recorded_by: null, class_session_id: null },
      ]);
      expect(await rows(tx, sql`select student_id from app_session_absences(${f.s1}) where student_id = ${f.an}`)).toHaveLength(1);
    }));

  it("the confirmation reaches the parent who wrote whatever the family chose; another parent's does not", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`update student set message_recipient = 'student' where id = ${f.an}`);
      await setRequestContext(tx, system());
      const r = await record(tx, await conversation(tx, f.guardian), f.an, addDays(f.today, 1));
      expect((await worker(tx, r.message_id!)).allowed).toBe(true);
      const id = randomUUID();
      await tx.execute(sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
                           values (${id}, ${A.id}, ${f.branch}, 'absence_confirmation', 'guardian', ${f.an}, ${f.other}, 'absence_report', ${r.absence_report_id})`);
      expect(await worker(tx, id)).toMatchObject({ allowed: false, phone: false });
    }));

  it("writes nothing for another family's child, a child who left, a bad range, a past, begun, marked or empty day", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian);
      const day = (n: number) => addDays(f.today, n);
      const outcome = async (student: string, from: string, to = from) => (await record(tx, conv, student, from, to)).outcome;
      expect(await outcome(f.stranger, day(1))).toBe("not_found");
      expect(await outcome(B.records.students[0].id, day(1))).toBe("not_found");
      expect(await outcome(f.left, day(1))).toBe("not_found");
      expect(await outcome(f.an, day(3), day(1))).toBe("invalid_range");
      expect(await outcome(f.an, day(1), day(63))).toBe("invalid_range");
      expect(await outcome(f.an, day(-1), day(1))).toBe("in_past");
      expect(await record(tx, conv, f.an, day(0), day(1))).toMatchObject({ outcome: "session_started", class_session_ids: [f.sToday], message_id: null });
      expect(await outcome(f.an, day(2))).toBe("no_sessions");
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                           values (${A.id}, ${f.branch}, ${f.s1}, ${f.classId}, ${f.roster}, ${f.an}, 'present')`);
      await setRequestContext(tx, system());
      expect(await record(tx, conv, f.an, day(1), day(3))).toMatchObject({ outcome: "session_marked", class_session_ids: [f.s1] });
      expect((await attempt(tx, recordSql(conv, f.an, day(3), day(3), " ")))?.[0]).toBe("22023");
      expect((await attempt(tx, recordSql(conv, f.an, day(3), day(3), "x".repeat(501))))?.[0]).toBe("22023");
      expect((await record(tx, MADE_UP, f.an, day(3))).outcome).toBe("not_open");
      expect((await record(tx, await conversation(tx, f.guardian, "needs_review"), f.an, day(3))).outcome, "staff have it").toBe("not_open");
      expect(await rows(tx, sql`select state, student_id from absence_conversation where id = ${conv}`)).toEqual([{ state: "collecting", student_id: null }]);
      await setRequestContext(tx, staff("owner"));
      expect(await rows(tx, sql`select 1 from absence_report where student_id in (${f.an}, ${f.left}, ${f.stranger})`)).toEqual([]);
    }));

  it("the app role as the system actor still inserts no report itself", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await conversation(tx, f.guardian);
      const q = sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source) values (${A.id}, ${f.branch}, ${f.an}, ${f.today}, ${f.today}, 'x', 'zalo')`;
      expect((await attempt(tx, q))?.[0]).toBe("42501");
    }));
});

describe("absence_conversation rules (0187)", () => {
  it("the job cannot name another family's child, nor another child's report", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian, "collecting", f.an);
      const set = (q: ReturnType<typeof sql>) => attempt(tx, sql`update absence_conversation set ${q} where id = ${conv}`);
      expect(await set(sql`student_id = ${f.stranger}`)).toEqual(["23514", "absence_conversation_student"]);
      expect(await attempt(tx, sql`insert into absence_conversation (tenant_id, guardian_id, channel, student_id) values (${A.id}, ${f.guardian}, 'zalo', ${f.stranger})`)).toEqual([
        "23514",
        "absence_conversation_student",
      ]);
      await setRequestContext(tx, staff("owner"));
      const [report] = await rows<{ id: string }>(tx, sql`select id from absence_report where student_id <> ${f.an} limit 1`);
      await setRequestContext(tx, system());
      expect(await set(sql`absence_report_id = ${report.id}`)).toEqual(["23514", "absence_conversation_report"]);
    }));

  it("a question has an end, a review has a reason from the list, and staff change neither", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian);
      const set = (q: ReturnType<typeof sql>) => attempt(tx, sql`update absence_conversation set ${q} where id = ${conv}`);
      expect(await set(sql`state = 'awaiting_reply', review_due_at = null`)).toEqual(["23514", "absence_conversation_review_due_check"]);
      expect(await set(sql`state = 'needs_review'`)).toEqual(["23514", "absence_conversation_review_reason_check"]);
      expect(await set(sql`review_reason = 'Cháu bị ốm (mẫu)'`)).toEqual(["23514", "absence_conversation_review_reason_check"]);
      expect(await set(sql`state = 'needs_review', review_reason = 'ai_timeout'`)).toBeNull();
      expect(await attempt(tx, sql`update inbound_message set process_attempts = process_attempts + 1`)).toBeNull();
      await setRequestContext(tx, staff("owner"));
      expect(await set(sql`review_due_at = now()`)).toEqual(["42501", "absence_conversation_staff"]);
      expect(await set(sql`state = 'cancelled'`)).toBeNull();
    }));
});

describe("absence_follow_up messages (0187)", () => {
  it("go to the parent who wrote only, about a child of theirs, while the question is open", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian, "awaiting_reply");
      const first = await followUp(tx, f, conv);
      expect(await worker(tx, first)).toEqual({ ok: true, cancelled: false, allowed: true, phone: true });
      const toOther = await followUp(tx, f, conv, { guardian: f.other });
      expect(await worker(tx, toOther)).toMatchObject({ allowed: false, phone: false });
      const theirs = await conversation(tx, f.other, "awaiting_reply", f.an);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${f.stranger}, ${f.other}, 'mother')`);
      await setRequestContext(tx, system());
      expect((await worker(tx, await followUp(tx, f, theirs, { guardian: f.other, student: f.stranger }))).ok, "another child than the known one").toBe(false);
      expect((await worker(tx, await followUp(tx, f, MADE_UP))).ok).toBe(false);
      await tx.execute(sql`update absence_conversation set state = 'needs_review', review_reason = 'no_answer' where id = ${conv}`);
      expect((await worker(tx, first)).cancelled).toBe(true);
    }));

  it("are numbered, to a guardian, about a conversation; staff cannot file one", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian, "awaiting_reply");
      await expect(tx.transaction((sp) => followUp(sp, f, conv, { occasion: "" }))).rejects.toMatchObject({ cause: { constraint_name: "message_absence_follow_up_check" } });
      await setRequestContext(tx, staff("owner"));
      const q = sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, requested_by)
                    values (${A.id}, ${f.branch}, 'absence_follow_up', 'guardian', ${f.an}, ${f.guardian}, 'absence_conversation', ${conv}, ${staff("owner").userId})`;
      expect((await attempt(tx, q))?.[0]).toBe("42501");
    }));
});

describe("rollback of 0187", () => {
  it("rolls back and re-applies, and refuses while a question exists or waits for an answer", () =>
    scenario(async (tx) => {
      const state = async () => ({
        fns: await rows(tx, sql`select proname, md5(pg_get_functiondef(oid)) as h from pg_proc
                                 where pronamespace = 'public'::regnamespace and (proname like 'app_message%' or proname like '%absence%') order by 1`),
        checks: await rows(tx, sql`select conname, pg_get_constraintdef(oid) as d from pg_constraint where conrelid in
                                    ('message'::regclass, 'message_setting'::regclass, 'message_template'::regclass, 'message_template_default'::regclass,
                                     'absence_conversation'::regclass, 'inbound_message'::regclass) and contype = 'c' order by 1`),
        policy: await rows(tx, sql`select pg_get_expr(polwithcheck, polrelid) as p from pg_policy where polname = 'absence_report_owner_insert'`),
      });
      const before = await state();
      await tx.execute(sql.raw(ROLLBACK_0187));
      expect(await rows(tx, sql`select to_regprocedure('app_absence_candidates(uuid, integer)')::text as f`)).toEqual([{ f: null }]);
      expect(await state()).not.toEqual(before);
      await tx.execute(sql.raw(REAPPLY_0187));
      expect(await state()).toEqual(before);
      const refused = (text: RegExp) => expect(tx.transaction((sp) => sp.execute(sql.raw(ROLLBACK_0187)))).rejects.toMatchObject({ cause: { message: expect.stringMatching(text) } });
      const f = await family(tx);
      const conv = await conversation(tx, f.guardian, "awaiting_reply");
      await refused(/wait for a parent/);
      await followUp(tx, f, conv);
      await refused(/absence_follow_up messages/);
    }, owner.db));
});
