// The staff review queue of parents' absence messages (issue #134, migration 0191, ADR 0030 §8) as the APP role: staff
// record an absence from a conversation or from ordinary messages, the refusals, dismissing with a note, the roster
// flag, tenant and branch isolation, who files the question (#678), and the rollback. Every case is rolled back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { AUTOMATIC_ONLY_MESSAGE_TYPES, STAFF_ROLES, SYSTEM_ONLY_MESSAGE_TYPES, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { ReviewRecordRow } from "@/features/absence-review/types";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import { A, B, addDays, family, rows, staff, system, type Family } from "./absence-family";
import { REAPPLY_0191, ROLLBACK_0191 } from "./rollback-0191";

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

const at = (branchIds: string[], role: StaffRole) => ({ ...staff(role), branchIds }) as Extract<RequestContext, { role: StaffRole }>;
const noJobs = { sendDeliver: async () => {} } as unknown as Parameters<typeof enqueueMessage>[3];

type ConversationOver = { state?: string; student?: string | null; extracted?: Record<string, string>; reason?: string };
async function conversation(tx: Tx, f: Family, { state = "needs_review", student = null, extracted = {}, reason = "follow_ups_used" }: ConversationOver = {}) {
  await setRequestContext(tx, system());
  const [r] = await rows<{ id: string; version: number }>(
    tx,
    sql`insert into absence_conversation (tenant_id, guardian_id, channel, state, student_id, extracted, review_due_at, review_reason)
        values (${A.id}, ${f.guardian}, 'zalo', ${state}, ${student}, ${JSON.stringify(extracted)}::jsonb, now() + interval '1 day',
                ${state === "needs_review" ? reason : null}) returning id, version`,
  );
  return r;
}
async function message(tx: Tx, f: Family, conv: string | null = null, status = "needs_review"): Promise<string> {
  await setRequestContext(tx, system());
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, matched_guardian_id, body, received_at, status, absence_conversation_id)
        values (${A.id}, 'zalo', ${`test134-${randomUUID()}`}, 'fake-zalo-134', ${f.guardian}, 'Tin nhắn mẫu', now(), ${status}, ${conv}) returning id`,
  );
  return r.id;
}
type Item = { conversation?: { id: string; version: number }; guardian?: string; messages?: string[] };
const recordSql = (i: Item, student: string, from: string, to = from, reason = "Ốm (mẫu)") =>
  sql`select * from app_absence_review_record(${i.conversation?.id ?? null}, ${i.conversation?.version ?? null}, ${i.guardian ?? null},
        ${sql.param(`{${(i.messages ?? []).join(",")}}`)}::uuid[], ${student}, ${from}::date, ${to}::date, ${reason})`;
const record = async (tx: Tx, i: Item, student: string, from: string, to = from) => (await rows<ReviewRecordRow>(tx, recordSql(i, student, from, to)))[0];
const conversationState = (tx: Tx, id: string) =>
  rows(tx, sql`select state, student_id, absence_report_id, resolved_by, closed_at is not null as closed, review_note from absence_conversation where id = ${id}`);
const messageState = async (tx: Tx, id: string) =>
  (await rows<{ status: string; conv: string | null; by: string | null }>(tx, sql`select status, absence_conversation_id as conv, reviewed_by as by from inbound_message where id = ${id}`))[0];

describe("app_absence_review_record (0191)", () => {
  it.each(["owner", "branch_manager", "sales"] as const)("a %s records a conversation: report, messages and replies closed, a newer message left", (role) =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f, { student: f.an });
      const [own, reply, later] = [await message(tx, f, c.id), await message(tx, f), await message(tx, f)];
      const ctx = at([f.branch], role);
      await setRequestContext(tx, ctx);
      const day = addDays(f.today, 1);
      const r = await record(tx, { conversation: c, messages: [reply] }, f.an, day);
      expect(r).toMatchObject({ outcome: "recorded", conversation_id: c.id, guardian_id: f.guardian, branch_id: f.branch, class_session_ids: [f.s1], marked_session_ids: [] });
      expect(await rows(tx, sql`select student_id, from_date::text as f, to_date::text as t, source, status, recorded_by, original_message from absence_report where id = ${r.absence_report_id}`)).toEqual([
        { student_id: f.an, f: day, t: day, source: "zalo", status: "recorded", recorded_by: ctx.userId, original_message: null },
      ]);
      expect(await conversationState(tx, c.id)).toEqual([
        { state: "completed", student_id: f.an, absence_report_id: r.absence_report_id, resolved_by: ctx.userId, closed: true, review_note: null },
      ]);
      const done = { status: "processed", conv: c.id, by: ctx.userId };
      expect([await messageState(tx, own), await messageState(tx, reply), await messageState(tx, later)]).toEqual([done, done, { status: "needs_review", conv: null, by: null }]);
      // A second click finds it closed.
      expect(await record(tx, { conversation: c }, f.an, day)).toMatchObject({ outcome: "stale", absence_report_id: null });
    }));

  it("the parent who wrote gets one confirmation, also when notices go to the student only", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f);
      await message(tx, f, c.id);
      const ctx = at([f.branch], "sales");
      await setRequestContext(tx, ctx);
      await tx.execute(sql`update student set message_recipient = 'student' where id = ${f.an}`);
      const r = await record(tx, { conversation: c }, f.an, addDays(f.today, 1));
      const confirm = () =>
        enqueueMessage(tx, ctx, { type: "absence_confirmation", branchId: r.branch_id!, studentId: f.an, recipient: { kind: "guardian", guardianId: r.guardian_id! }, relatedId: r.absence_report_id! }, noJobs);
      await confirm();
      await confirm();
      await setRequestContext(tx, system());
      const sent = await rows<{ id: string; guardian_id: string }>(tx, sql`select id, guardian_id from message where related_id = ${r.absence_report_id}`);
      expect(sent).toEqual([{ id: expect.any(String), guardian_id: f.guardian }]);
      expect(await rows(tx, sql`select recipient_allowed as allowed, phone is not null as phone from app_message_recipient(${sent[0].id})`)).toEqual([{ allowed: true, phone: true }]);
    }));

  it("a late report keeps the saved mark and withdraws the unsent absent notice", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f, { student: f.an, reason: "session_marked" });
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                           select tenant_id, branch_id, ${f.sToday}, class_id, id, student_id, 'absent' from class_enrolment where id = ${f.roster}`);
      await enqueueMessage(tx, staff("owner"), { type: "absent_notice", branchId: f.branch, studentId: f.an, recipient: { kind: "student" }, relatedId: f.sToday }, noJobs);
      await setRequestContext(tx, system());
      const [notice] = await rows<{ id: string }>(tx, sql`select id from message where related_id = ${f.sToday}`);
      const due = async () => (await rows(tx, sql`select cancelled from app_message_render_values(${notice.id})`))[0];
      expect(await due()).toEqual({ cancelled: false });
      await setRequestContext(tx, at([f.branch], "branch_manager"));
      const r = await record(tx, { conversation: c }, f.an, f.today);
      expect(r).toMatchObject({ outcome: "recorded", class_session_ids: [f.sToday], marked_session_ids: [f.sToday] });
      expect(await rows(tx, sql`select status from attendance where class_session_id = ${f.sToday} and student_id = ${f.an}`)).toEqual([{ status: "absent" }]);
      expect(await rows(tx, sql`select student_id, status from app_session_absences(${f.sToday})`)).toEqual([{ student_id: f.an, status: "recorded" }]);
      await setRequestContext(tx, system());
      expect(await due()).toEqual({ cancelled: true });
    }));

  it("ordinary messages open their own conversation, so the confirmation finds who wrote", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const [m1, m2] = [await message(tx, f), await message(tx, f)];
      const ctx = at([f.branch], "branch_manager");
      await setRequestContext(tx, ctx);
      const r = await record(tx, { guardian: f.guardian, messages: [m1] }, f.an, addDays(f.today, 1), addDays(f.today, 3));
      expect(r).toMatchObject({ outcome: "recorded", class_session_ids: [f.s1, f.s3] });
      expect(await conversationState(tx, r.conversation_id!)).toMatchObject([{ state: "completed", student_id: f.an, resolved_by: ctx.userId }]);
      expect([await messageState(tx, m1), await messageState(tx, m2)]).toMatchObject([{ status: "processed", conv: r.conversation_id }, { status: "needs_review", conv: null }]);
      // Covered dates are not written twice; the second message still completes.
      const again = await record(tx, { guardian: f.guardian, messages: [m2] }, f.an, addDays(f.today, 3));
      expect(again).toMatchObject({ outcome: "already_recorded", absence_report_id: r.absence_report_id });
      expect(again.conversation_id).not.toBe(r.conversation_id);
    }));

  it("ordinary messages complete the parent's open conversation and withdraw its question", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f, { state: "awaiting_reply", student: f.an });
      const q = randomUUID();
      await tx.execute(sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
                           values (${q}, ${A.id}, ${f.branch}, 'absence_follow_up', 'guardian', ${f.an}, ${f.guardian}, 'absence_conversation', ${c.id}, 'q1')`);
      const m = await message(tx, f);
      await setRequestContext(tx, at([f.branch], "sales"));
      expect(await record(tx, { guardian: f.guardian, messages: [m] }, f.an, addDays(f.today, 1))).toMatchObject({ outcome: "recorded", conversation_id: c.id });
      await setRequestContext(tx, system());
      expect(await rows(tx, sql`select cancelled from app_message_render_values(${q})`)).toEqual([{ cancelled: true }]);
    }));

  it("refusals write nothing", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f);
      const closed = await conversation(tx, f, { state: "collecting" });
      const [m, used] = [await message(tx, f), await message(tx, f, c.id)];
      const day = addDays(f.today, 1);
      await setRequestContext(tx, at([f.branch], "branch_manager"));
      const outcome = async (i: Item, student = f.an, from = day, to = from) => (await record(tx, i, student, from, to)).outcome;
      const ok: Item = { conversation: c };
      expect({
        version: await outcome({ conversation: { ...c, version: c.version + 1 } }),
        notWaiting: await outcome({ conversation: closed }),
        handledMessage: await outcome({ conversation: c, messages: [used] }),
        unknownMessage: await outcome({ guardian: f.guardian, messages: [m, randomUUID()] }),
        otherParentsMessage: await outcome({ guardian: f.other, messages: [m] }),
        unknownConversation: await outcome({ conversation: { id: randomUUID(), version: 1 } }),
        stranger: await outcome(ok, f.stranger),
        backwards: await outcome(ok, f.an, day, f.today),
        tooLong: await outcome(ok, f.an, day, addDays(day, 62)),
        tooOld: await outcome(ok, f.an, addDays(f.today, -32), f.today),
        noSessions: await outcome(ok, f.an, addDays(f.today, 2)),
      }).toEqual({
        version: "stale",
        notWaiting: "stale",
        handledMessage: "stale",
        unknownMessage: "stale",
        otherParentsMessage: "stale",
        unknownConversation: "not_found",
        stranger: "not_found",
        backwards: "invalid_range",
        tooLong: "invalid_range",
        tooOld: "too_old",
        noSessions: "no_sessions",
      });
      expect(await attempt(tx, recordSql(ok, f.an, day, day, "  "))).toEqual(["22023", undefined]);
      expect(await attempt(tx, recordSql({}, f.an, day))).toEqual(["22023", undefined]);
      expect(await attempt(tx, recordSql({ guardian: f.guardian }, f.an, day))).toEqual(["22023", undefined]);
      expect(await attempt(tx, recordSql({ conversation: c, guardian: f.guardian, messages: [m] }, f.an, day))).toEqual(["22023", undefined]);
      expect(await rows(tx, sql`select 1 from absence_report where student_id in (${f.an}, ${f.stranger})`)).toEqual([]);
      expect(await conversationState(tx, c.id)).toMatchObject([{ state: "needs_review" }]);
    }));

  it("is refused to other roles, other branches and the other center", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f);
      const m = await message(tx, f);
      const day = addDays(f.today, 1);
      for (const role of STAFF_ROLES.filter((r) => !["owner", "branch_manager", "sales"].includes(r))) {
        await setRequestContext(tx, staff(role));
        expect(await attempt(tx, recordSql({ conversation: c }, f.an, day)), role).toEqual(["42501", undefined]);
      }
      await setRequestContext(tx, system());
      expect(await attempt(tx, recordSql({ conversation: c }, f.an, day))).toEqual(["42501", undefined]);
      const elsewhere = A.branches.map((b) => b.id).filter((b) => b !== f.branch);
      for (const ctx of [at(elsewhere, "branch_manager"), at(elsewhere, "sales"), staff("owner", B)]) {
        await setRequestContext(tx, ctx);
        expect((await record(tx, { conversation: c }, f.an, day)).outcome).toBe("not_found");
        expect((await record(tx, { guardian: f.guardian, messages: [m] }, f.an, day)).outcome).toBe("not_found");
      }
      // Still only the job opens a conversation directly.
      await setRequestContext(tx, staff("owner"));
      expect((await attempt(tx, sql`insert into absence_conversation (tenant_id, guardian_id, channel) values (${A.id}, ${f.guardian}, 'zalo')`))?.[0]).toBe("42501");
    }));
});

describe("dismissing (0191)", () => {
  it("a conversation needs a note; the note is fixed once it is closed; completing needs a report", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f);
      await setRequestContext(tx, at([f.branch], "sales"));
      const set = (q: ReturnType<typeof sql>) => sql`update absence_conversation set ${q} where id = ${c.id}`;
      expect(await attempt(tx, set(sql`state = 'cancelled'`))).toEqual(["23514", "absence_conversation_dismiss_note"]);
      expect(await attempt(tx, set(sql`state = 'completed'`))).toEqual(["23514", "absence_conversation_complete_report"]);
      expect(await attempt(tx, set(sql`state = 'cancelled', review_note = ' x '`))).toEqual(["23514", "absence_conversation_review_note_check"]);
      await tx.execute(set(sql`review_note = 'Chưa đóng (mẫu)'`));
      expect(await conversationState(tx, c.id)).toMatchObject([{ state: "needs_review", review_note: null }]);
      await tx.execute(set(sql`state = 'cancelled', review_note = 'Đã gọi điện (mẫu)'`));
      await tx.execute(set(sql`review_note = 'Sửa lại (mẫu)'`));
      expect(await conversationState(tx, c.id)).toMatchObject([{ state: "cancelled", review_note: "Đã gọi điện (mẫu)", resolved_by: at([], "sales").userId, closed: true }]);
      // Reopened, it loses the note: dismissing again needs a new one.
      await tx.execute(set(sql`state = 'needs_review'`));
      expect(await conversationState(tx, c.id)).toMatchObject([{ state: "needs_review", review_note: null, closed: false }]);
      expect(await attempt(tx, set(sql`state = 'cancelled'`))).toEqual(["23514", "absence_conversation_dismiss_note"]);
    }));

  it("an ordinary message may have a note, kept only with a status set by staff", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const [m, plain] = [await message(tx, f), await message(tx, f)];
      const note = async (id: string) => (await rows(tx, sql`select status, review_note as note from inbound_message where id = ${id}`))[0];
      await tx.execute(sql`update inbound_message set status = 'received', review_note = 'x' where id = ${m}`);
      expect(await note(m)).toEqual({ status: "received", note: null });
      await setRequestContext(tx, at([f.branch], "branch_manager"));
      await tx.execute(sql`update inbound_message set status = 'dismissed', review_note = 'Hỏi học phí (mẫu)' where id = ${m}`);
      await tx.execute(sql`update inbound_message set review_note = null where id = ${m}`);
      await tx.execute(sql`update inbound_message set status = 'dismissed' where id = ${plain}`);
      expect([await note(m), await note(plain)]).toEqual([{ status: "dismissed", note: "Hỏi học phí (mẫu)" }, { status: "dismissed", note: null }]);
    }));
});

describe("app_session_absence_flags (0191)", () => {
  /** The seeded teacher teaches the three sessions. */
  async function taught(tx: Tx): Promise<Family> {
    const f = await family(tx);
    await setRequestContext(tx, staff("teacher"));
    const [{ me }] = await rows<{ me: string }>(tx, sql`select app_current_teacher_id() as me`);
    await setRequestContext(tx, staff("owner"));
    await tx.execute(sql`update class_session set teacher_id = ${me} where id in (${f.sToday}, ${f.s1})`);
    return f;
  }
  const flags = async (tx: Tx, session: string, ctx: RequestContext = staff("teacher")) => {
    await setRequestContext(tx, ctx);
    return (await rows<{ student_id: string }>(tx, sql`select student_id from app_session_absence_flags(${session})`)).map((r) => r.student_id);
  };

  it("flags the student for the teacher of the session, on the days the parent named", () =>
    scenario(async (tx) => {
      const f = await taught(tx);
      const day = addDays(f.today, 1);
      const c = await conversation(tx, f, { student: f.an, extracted: { fromDate: day, toDate: day } });
      expect([await flags(tx, f.s1), await flags(tx, f.sToday), await flags(tx, f.s3)]).toEqual([[f.an], [], []]);
      // Only the ids: the teacher still reads no conversation, message or family link.
      expect(await rows(tx, sql`select (select count(*)::int from absence_conversation) as c, (select count(*)::int from inbound_message) as m,
                                       (select count(*)::int from student_guardian) as g`)).toEqual([{ c: 0, m: 0, g: 0 }]);
      await setRequestContext(tx, at([f.branch], "sales"));
      await record(tx, { conversation: c }, f.an, day);
      expect(await flags(tx, f.s1)).toEqual([]);
    }));

  it("without dates: from the first message for a week; without a child: the parent's children on the roster", () =>
    scenario(async (tx) => {
      const f = await taught(tx);
      const c = await conversation(tx, f);
      expect([await flags(tx, f.sToday), await flags(tx, f.s1)]).toEqual([[f.an], [f.an]]);
      await setRequestContext(tx, system());
      await tx.execute(sql`update absence_conversation set last_message_at = now() - interval '9 days' where id = ${c.id}`);
      expect(await flags(tx, f.s1)).toEqual([]);
    }));

  it("not while the question is open, after it is closed, or when a report already covers the day", () =>
    scenario(async (tx) => {
      const f = await taught(tx);
      await conversation(tx, f, { state: "awaiting_reply", student: f.an });
      expect(await flags(tx, f.s1)).toEqual([]);
      await conversation(tx, f, { student: f.an });
      expect(await flags(tx, f.s1)).toEqual([f.an]);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
                           values (${A.id}, ${f.branch}, ${f.an}, ${addDays(f.today, 1)}, ${addDays(f.today, 1)}, 'Ốm (mẫu)', 'staff', 'recorded')`);
      expect([await flags(tx, f.s1), await flags(tx, f.sToday)]).toEqual([[], [f.an]]);
    }));

  it("is empty for a teacher asking about a session they do not teach", () =>
    scenario(async (tx) => {
      const f = await taught(tx);
      // The third session stays with no teacher of ours, and the parent named its day.
      await conversation(tx, f, { student: f.an, extracted: { fromDate: addDays(f.today, 1), toDate: addDays(f.today, 3) } });
      expect([await flags(tx, f.s3, staff("owner")), await flags(tx, f.s3)]).toEqual([[f.an], []]);
      expect(await flags(tx, f.s1)).toEqual([f.an]);
    }));

  it("is empty for HR, accountants, other branches and the other center", () =>
    scenario(async (tx) => {
      const f = await taught(tx);
      await conversation(tx, f, { student: f.an });
      const elsewhere = A.branches.map((b) => b.id).filter((b) => b !== f.branch);
      const seen = {
        owner: await flags(tx, f.s1, staff("owner")),
        manager: await flags(tx, f.s1, at([f.branch], "branch_manager")),
        managerElsewhere: await flags(tx, f.s1, at(elsewhere, "branch_manager")),
        hr: await flags(tx, f.s1, staff("hr")),
        accountant: await flags(tx, f.s1, staff("accountant")),
        otherCenter: await flags(tx, f.s1, staff("owner", B)),
      };
      expect(seen).toEqual({ owner: [f.an], manager: [f.an], managerElsewhere: [], hr: [], accountant: [], otherCenter: [] });
    }));
});

describe("the question to the parent (#678)", () => {
  it("is filed by the job only and never waits for approval, but can be switched off", () =>
    scenario(async (tx) => {
      for (const role of STAFF_ROLES) {
        await setRequestContext(tx, staff(role));
        for (const type of SYSTEM_ONLY_MESSAGE_TYPES) {
          expect(await rows(tx, sql`select app_message_type_allowed(${type}) as ok`), `${role} ${type}`).toEqual([{ ok: false }]);
        }
      }
      await setRequestContext(tx, staff("owner"));
      for (const type of AUTOMATIC_ONLY_MESSAGE_TYPES) {
        await tx.execute(sql`delete from message_setting where message_type = ${type}`);
        const save = (mode: string, enabled: boolean) => sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
                                                           values (${A.id}, ${type}, ${mode}, ${enabled}, ${staff("owner").userId})`;
        expect(await attempt(tx, save("staff_approval", true))).toEqual(["23514", "message_setting_automatic_only_check"]);
        expect(await attempt(tx, save("automatic", false))).toBeNull();
      }
      await setRequestContext(tx, system());
      const f = await family(tx);
      await conversation(tx, f, { reason: "questions_off" });
    }));
});

describe("rollback of 0191", () => {
  it("restores the functions, checks and policies, comes back the same, and refuses while notes or new codes exist", () =>
    scenario(async (tx) => {
      const state = async () => ({
        fns: await rows(tx, sql`select proname, md5(pg_get_functiondef(oid)) as h from pg_proc
                                 where pronamespace = 'public'::regnamespace and (proname like 'app_message%' or proname like '%absence%' or proname like 'inbound%') order by 1`),
        checks: await rows(tx, sql`select conname, pg_get_constraintdef(oid) as d from pg_constraint where conrelid in
                                    ('message_setting'::regclass, 'absence_conversation'::regclass, 'inbound_message'::regclass, 'audit_log'::regclass) and contype = 'c' order by 1`),
        policies: await rows(tx, sql`select polname, polroles::regrole[]::text as roles, pg_get_expr(polqual, polrelid) as q, pg_get_expr(polwithcheck, polrelid) as w
                                       from pg_policy where polrelid in ('absence_conversation'::regclass, 'student_guardian'::regclass) order by 1`),
      });
      const before = await state();
      await tx.execute(sql.raw(ROLLBACK_0191));
      const down = await state();
      expect(down.policies.length).toBe(before.policies.length - 2);
      expect(down.fns.length).toBe(before.fns.length - 2);
      await tx.execute(sql.raw(REAPPLY_0191));
      expect(await state()).toEqual(before);

      const refused = (text: RegExp) => expect(tx.transaction((sp) => sp.execute(sql.raw(ROLLBACK_0191)))).rejects.toMatchObject({ cause: { message: expect.stringMatching(text) } });
      const undo = async (fn: (sp: Tx) => Promise<void>) => {
        await tx.transaction(async (sp) => {
          await fn(sp);
          throw new Rollback();
        }).catch((e: unknown) => {
          if (!(e instanceof Rollback)) throw e;
        });
      };
      const f = await family(tx);
      await undo(async (sp) => {
        await conversation(sp, f, { reason: "questions_off" });
        await refused(/questions_off/);
      });
      await undo(async (sp) => {
        const m = await message(sp, f);
        await setRequestContext(sp, staff("owner"));
        await sp.execute(sql`update inbound_message set status = 'dismissed', review_note = 'Mẫu' where id = ${m}`);
        await refused(/staff notes/);
      });
      await undo(async (sp) => {
        await sp.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'absence_review.viewed', 'guardian')`);
        await refused(/absence review entries/);
      });
    }, owner.db));
});
