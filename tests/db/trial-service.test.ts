// Trial lessons service (issue #154; architecture.md §4 "Migrated: trial lessons") as the APP role
// under row-level security: listTrialSessions, bookTrial, cancelTrial, listLeadTrials, and the
// attendance save's hook (syncTrialDone). Covers who may book (owner, branch manager, sales of the
// branch; HR, accountant and teacher refused; another branch's lead or session not found), the
// stage move with the setting on and off, the consent outcomes and the message filed, capacity
// (room, class maximum, the owner's reason), student clashes (sales stopped, a manager overrides),
// cancel before and after attendance, the teacher's save moving the lead to trial done, no absent
// notice for a trial place, and two bookings of the last seat. Fixtures are written as the owner
// inside rolled-back transactions on the seed center A (the race commits its own and deletes it).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { saveAttendance } from "@/features/attendance/service";
import { listTrialSessions, placeTrial } from "@/features/classes/trial-places";
import { bookTrial, cancelTrial, listLeadTrials } from "@/features/trials/service";
import type { StaffContext } from "@/lib/auth/session";
import { createFakeQueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage } from "@/lib/messaging/queue/deliver";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [T1] = A.records.schedule.teachers;
const [starters] = A.records.courses;

function ctx(role: StaffRole, over: Partial<StaffContext> = {}): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds, ...over };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1
const sales = () => ctx("sales"); // branch 2
const teacher = () => ctx("teacher"); // teacher 1, both branches

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    owner(),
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
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
function recordingJobs(): JobSender & { sent: DeliverPayload[] } {
  const sent: DeliverPayload[] = [];
  return {
    sent,
    async sendDeliver(_tx, payload) {
      sent.push(payload);
    },
  };
}

let seq = 0;
const tag = () => `${Date.now().toString(36)}${++seq}`;

/** As the owner: a fake lead (student in status lead + lead row) at the branch, in `stage` (default enquiry). */
async function newLead(tx: Tx, branchId: string, stage = "enquiry"): Promise<string> {
  await as(tx, owner());
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
        values (${A.id}, ${branchId}, ${`TR-${tag()}`}, ${`Học Viên Học Thử ${seq} (Mẫu)`}, 'lead') returning id`,
  );
  await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${s.id}, ${branchId})`);
  if (stage !== "enquiry") {
    await tx.execute(sql`select app_lead_move(${s.id}::uuid, ${stage}::text, ${stage === "lost" ? "other" : null}::text, null::text)`);
  }
  return s.id;
}
/** As the owner: a class (planned or open) with a room, and one session `startsIn` from now. */
async function newSession(
  tx: Tx,
  o: { branchId: string; max?: number; room?: number; startsIn?: string; status?: string; sessionStatus?: string; classStatus?: string } = { branchId: B1 },
): Promise<{ classId: string; sessionId: string; day: string }> {
  await as(tx, owner());
  const code = `TR-${tag()}`;
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${o.branchId}, ${`Phòng ${code}`}, ${o.room ?? 12}) returning id`,
  );
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
        values (${A.id}, ${o.branchId}, ${starters.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${T1.id}, ${r.id}, (now() - interval '10 days')::date,
                ${o.max ?? 10}, ${o.classStatus ?? "open"}) returning id`,
  );
  const [s] = await rows<{ id: string; day: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
        values (${A.id}, ${o.branchId}, ${c.id}, 1, now() + ${o.startsIn ?? "2 days"}::interval, now() + ${o.startsIn ?? "2 days"}::interval + interval '90 minutes',
                ${r.id}, ${T1.id}, ${o.sessionStatus ?? "scheduled"})
        returning id::text, ((starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as day`,
  );
  return { classId: c.id, sessionId: s.id, day: s.day };
}
/** As the owner: a regular-looking filler place (a trial-tagged one, which needs no enrolment) for a new student at the branch. */
async function fill(tx: Tx, branchId: string, classId: string, day: string, n: number) {
  for (let i = 0; i < n; i++) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`TF-${tag()}`}, ${`Học Viên Lấp Chỗ ${seq} (Mẫu)`}) returning id`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
      values (${A.id}, ${branchId}, ${classId}, null, ${s.id}, ${day}, ${day}, 'trial')`);
  }
}
const stageOf = async (tx: Tx, id: string) => (await rows<{ stage: string }>(tx, sql`select stage from lead where student_id = ${id}`))[0]?.stage;
const placesOf = (tx: Tx, studentId: string) =>
  rows<{ id: string; tag: string; joined_on: string; left_on: string }>(
    tx,
    sql`select id::text, tag, joined_on::text, left_on::text from class_enrolment where student_id = ${studentId}`,
  );
type AuditRow = { action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> };
const auditsOf = (tx: Tx, action: string, studentId: string) =>
  rows<AuditRow>(
    tx,
    sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log
         where action = ${action} and (entity_id::text = ${studentId} or data->>'studentId' = ${studentId}) order by id`,
  );
const messagesOf = (tx: Tx, studentId: string) =>
  rows<{ message_type: string; related_id: string; recipient_kind: string; status: string }>(
    tx,
    sql`select message_type, related_id::text, recipient_kind, status from message where student_id = ${studentId} and message_type = 'trial_confirmation'`,
  );
const setSetting = (tx: Tx, key: string, value: string) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${value}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const grantMessages = (tx: Tx, studentId: string, decision = "granted") =>
  tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id, note)
    values (${A.id}, ${studentId}, 'messages', ${decision}, 'staff', 'test-154', ${owner().userId},
            ${decision === "withdrawn" ? "Ghi chú mẫu (FAKE)" : null})`);

/** As `c`: books the lead into the session. */
async function book(tx: Tx, c: StaffContext, studentId: string, sessionId: string, extra: Record<string, unknown> = {}, jobs: JobSender = recordingJobs()) {
  await as(tx, c);
  return bookTrial({ tx, jobs }, c, { studentId, classSessionId: sessionId, ...extra });
}

describe("who may book a trial (AC5)", () => {
  it("owner, branch manager and sales of the branch book; the lead appears on the roster tagged trial for that day", async () => {
    const out = await rolledBack(async (tx) => {
      const r: Record<string, unknown> = {};
      for (const [name, c, branch] of [
        ["owner", owner(), B1],
        ["manager", manager(), B1],
        ["sales", sales(), B2],
      ] as const) {
        const s = await newSession(tx, { branchId: branch });
        const lead = await newLead(tx, branch);
        const result = await book(tx, c, lead, s.sessionId);
        await as(tx, owner());
        const roster = await rows<{ student_id: string; tag: string }>(tx, sql`select student_id::text, tag from app_session_roster(${s.sessionId}::uuid)`);
        const places = await placesOf(tx, lead);
        r[name] = { result, roster: roster.filter((x) => x.student_id === lead).map((x) => x.tag), places, day: s.day };
      }
      return r as Record<string, { result: { ok: boolean; data?: { stage: string } }; roster: string[]; places: { tag: string; joined_on: string; left_on: string }[]; day: string }>;
    });
    for (const k of ["owner", "manager", "sales"]) {
      expect(out[k].result.ok, k).toBe(true);
      expect(out[k].roster, k).toEqual(["trial"]);
      expect(out[k].places, k).toHaveLength(1);
      expect(out[k].places[0]).toMatchObject({ tag: "trial", joined_on: out[k].day, left_on: out[k].day });
    }
  });

  it.each(["hr", "accountant", "teacher"] as const)("%s: 403 and no place", async (role) => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B1 });
      const lead = await newLead(tx, B1);
      await as(tx, ctx(role));
      const e = await refusal(bookTrial({ tx }, ctx(role), { studentId: lead, classSessionId: s.sessionId }));
      await as(tx, owner());
      return { e, places: await placesOf(tx, lead) };
    });
    expect(out.e).toMatchObject({ code: "auth.forbidden", permission: "leads.write" });
    expect(out.places).toHaveLength(0);
  });

  it("a lead or session of a branch the user does not hold is not found; an unknown id too; the booking branch must match", async () => {
    const out = await rolledBack(async (tx) => {
      const s1 = await newSession(tx, { branchId: B1 });
      const s2 = await newSession(tx, { branchId: B2 });
      const lead1 = await newLead(tx, B1);
      const lead2 = await newLead(tx, B2);
      return {
        salesOtherLead: await book(tx, sales(), lead1, s2.sessionId),
        salesOtherSession: await book(tx, sales(), lead2, s1.sessionId),
        unknownSession: await book(tx, owner(), lead1, "00000000-0000-4000-8000-00000000dead"),
        unknownLead: await book(tx, owner(), "00000000-0000-4000-8000-00000000dead", s1.sessionId),
        otherBranch: await book(tx, owner(), lead2, s1.sessionId),
        invalid: await book(tx, owner(), lead1, s1.sessionId, { surprise: 1 }),
      };
    });
    expect(out.salesOtherLead).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.salesOtherSession).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.unknownSession).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.unknownLead).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.otherBranch).toMatchObject({ ok: false, error: { code: "trials.other_branch" } });
    expect(out.invalid).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });
});

describe("the lead's stage (AC3)", () => {
  it("moves enquiry, placement test and trial done to trial with a history row and a lead.moved entry; trial stays", async () => {
    const out = await rolledBack(async (tx) => {
      const r: Record<string, unknown> = {};
      for (const from of ["enquiry", "placement_test", "trial_done", "trial"]) {
        const s = await newSession(tx, { branchId: B1 });
        const lead = await newLead(tx, B1, from);
        const result = await book(tx, manager(), lead, s.sessionId);
        await as(tx, owner());
        const events = await rows<{ from_stage: string; to_stage: string }>(
          tx,
          sql`select from_stage, to_stage from lead_stage_event where student_id = ${lead} and kind = 'stage' and to_stage = 'trial' order by occurred_at`,
        );
        r[from] = { result, stage: await stageOf(tx, lead), events: events.length, moved: await auditsOf(tx, "lead.moved", lead), booked: await auditsOf(tx, "trial.booked", lead) };
      }
      return r as Record<string, { result: { ok: boolean; data: { stage: string; stageMoved: boolean; placeId: string } }; stage: string; events: number; moved: AuditRow[]; booked: AuditRow[] }>;
    });
    for (const from of ["enquiry", "placement_test", "trial_done"]) {
      expect(out[from].result.data, from).toMatchObject({ stage: "trial", stageMoved: true });
      expect(out[from].stage).toBe("trial");
      expect(out[from].events).toBe(1);
      const last = out[from].moved.at(-1)!;
      expect(last.data).toMatchObject({ fromStage: from, toStage: "trial", automatic: true, trialPlaceId: out[from].result.data.placeId });
      expect(out[from].booked[0].data).toMatchObject({ fromStage: from, stageMoved: true });
    }
    expect(out.trial.result.data).toMatchObject({ stage: "trial", stageMoved: false });
    expect(out.trial.events).toBe(1); // the one newLead made to reach the stage; the booking added none
    expect(out.trial.booked[0].data).toMatchObject({ fromStage: "trial", stageMoved: false });
  });

  it("does not move the lead when the center turns the trial stages off; a lost lead cannot be booked", async () => {
    const out = await rolledBack(async (tx) => {
      await setSetting(tx, "leads.trial_stages", "false");
      const s = await newSession(tx, { branchId: B1 });
      const lead = await newLead(tx, B1);
      const result = await book(tx, owner(), lead, s.sessionId);
      await as(tx, owner());
      const lost = await newLead(tx, B1, "lost");
      return { result, stage: await stageOf(tx, lead), places: await placesOf(tx, lead), closed: await book(tx, owner(), lost, s.sessionId), lostPlaces: await placesOf(tx, lost) };
    });
    expect(out.result).toMatchObject({ ok: true, data: { stage: "enquiry", stageMoved: false } });
    expect(out.stage).toBe("enquiry");
    expect(out.places).toHaveLength(1);
    expect(out.closed).toMatchObject({ ok: false, error: { code: "trials.lead_closed" } });
    expect(out.lostPlaces).toHaveLength(0);
  });
});

describe("the family's confirmation (AC3, defaults row 231)", () => {
  it("is filed only when messages consent is granted; no consent, withdrawn consent or 'do not send' file nothing", async () => {
    const out = await rolledBack(async (tx) => {
      const jobs = recordingJobs();
      const s = await newSession(tx, { branchId: B1, max: 30 });
      const granted = await newLead(tx, B1);
      await grantMessages(tx, granted);
      const none = await newLead(tx, B1);
      const withdrawn = await newLead(tx, B1);
      await grantMessages(tx, withdrawn);
      await grantMessages(tx, withdrawn, "withdrawn");
      const optOut = await newLead(tx, B1);
      await grantMessages(tx, optOut);
      const results = {
        granted: await book(tx, manager(), granted, s.sessionId, {}, jobs),
        none: await book(tx, manager(), none, s.sessionId, {}, jobs),
        withdrawn: await book(tx, manager(), withdrawn, s.sessionId, {}, jobs),
        optOut: await book(tx, manager(), optOut, s.sessionId, { sendConfirmation: false }, jobs),
      };
      await as(tx, owner());
      return {
        results,
        msgs: { granted: await messagesOf(tx, granted), none: await messagesOf(tx, none), withdrawn: await messagesOf(tx, withdrawn), optOut: await messagesOf(tx, optOut) },
        sessionId: s.sessionId,
        jobs: jobs.sent.length,
        audit: (await auditsOf(tx, "trial.booked", none))[0],
      };
    });
    expect(out.results.granted).toMatchObject({ ok: true, data: { confirmation: "queued" } });
    expect(out.results.none).toMatchObject({ ok: true, data: { confirmation: "no_consent" } });
    expect(out.results.withdrawn).toMatchObject({ ok: true, data: { confirmation: "no_consent" } });
    expect(out.results.optOut).toMatchObject({ ok: true, data: { confirmation: "not_sent" } });
    expect(out.msgs.granted).toEqual([{ message_type: "trial_confirmation", related_id: out.sessionId, recipient_kind: "student", status: "queued" }]);
    expect(out.msgs.none).toHaveLength(0);
    expect(out.msgs.withdrawn).toHaveLength(0);
    expect(out.msgs.optOut).toHaveLength(0);
    expect(out.jobs).toBe(1);
    expect(out.audit.data).toMatchObject({ confirmation: "no_consent" });
  });

  it("sales file the confirmation too (they may file the type)", async () => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B2 });
      const lead = await newLead(tx, B2);
      await grantMessages(tx, lead);
      const result = await book(tx, sales(), lead, s.sessionId);
      await as(tx, owner());
      return { result, msgs: await messagesOf(tx, lead) };
    });
    expect(out.result).toMatchObject({ ok: true, data: { confirmation: "queued" } });
    expect(out.msgs).toHaveLength(1);
  });
});

describe("booking again after a cancel (#313, defaults row 231)", () => {
  /** 10:00 local tomorrow: outside quiet hours, before the session (3 days ahead). */
  const at = new Date(`${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T03:00:00Z`);
  const deliverAll = async (tx: Tx, ids: string[]) => {
    const out: string[] = [];
    for (const messageId of ids) {
      out.push(
        await deliverMessage(
          { tenantId: A.id, messageId },
          { channels: [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")], jobs: recordingJobs(), now: () => at, db: tx as unknown as Db },
        ),
      );
    }
    return out;
  };
  type Row = { id: string; occasion: string; status: string };
  const requests = async (tx: Tx, studentId: string) => {
    await as(tx, owner());
    return rows<Row>(
      tx,
      sql`select id::text, occasion, status from message
           where student_id = ${studentId} and message_type = 'trial_confirmation' and recipient_kind = 'student'`,
    );
  };
  async function booked(tx: Tx, studentId: string, sessionId: string, jobs: JobSender) {
    const r = await book(tx, manager(), studentId, sessionId, {}, jobs);
    if (!r.ok) throw new Error(r.error.code);
    return r.data.placeId;
  }
  const cancel = async (tx: Tx, placeId: string) => {
    await as(tx, manager());
    const r = await cancelTrial({ tx }, manager(), { placeId });
    expect(r.ok).toBe(true);
  };

  it("files a new confirmation for the new booking of the same session; a second click is refused and files nothing", async () => {
    const out = await rolledBack(async (tx) => {
      const jobs = recordingJobs();
      const s = await newSession(tx, { branchId: B1, startsIn: "3 days" });
      const lead = await newLead(tx, B1);
      await grantMessages(tx, lead);
      const first = await booked(tx, lead, s.sessionId, jobs);
      const again = await book(tx, manager(), lead, s.sessionId, {}, jobs);
      const afterDouble = await requests(tx, lead);
      const firstOutcome = await deliverAll(tx, afterDouble.map((m) => m.id));
      await cancel(tx, first);
      const second = await booked(tx, lead, s.sessionId, jobs);
      const all = await requests(tx, lead);
      const secondOutcome = await deliverAll(tx, all.filter((m) => m.id !== afterDouble[0].id).map((m) => m.id));
      return { first, second, again, afterDouble, firstOutcome, secondOutcome, all, jobs: jobs.sent.length };
    });
    const hex = (id: string) => id.replaceAll("-", "");
    expect(out.again).toMatchObject({ ok: false, error: { code: "trials.already_booked" } });
    expect(out.afterDouble.map((m) => m.occasion)).toEqual([hex(out.first)]);
    expect(out.all.map((m) => m.occasion).sort()).toEqual([hex(out.first), hex(out.second)].sort());
    expect(out.jobs).toBe(2);
    // Both requests are taken up by the worker (forwarded to the family's guardians, or none linked), neither dropped.
    expect(out.secondOutcome).toEqual(out.firstOutcome);
    expect(out.secondOutcome).not.toContain("cancelled");
  });

  it("a first confirmation still pending is cancelled by the worker once the trial is booked again: one message, not two", async () => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B1, startsIn: "3 days" });
      const lead = await newLead(tx, B1);
      await grantMessages(tx, lead);
      // The student receives the messages: no fan-out, the request itself is sent.
      await tx.execute(sql`update student set message_recipient = 'student', phone = '0100999313' where id = ${lead}`);
      const first = await booked(tx, lead, s.sessionId, recordingJobs());
      await cancel(tx, first);
      const second = await booked(tx, lead, s.sessionId, recordingJobs());
      const msgs = await requests(tx, lead);
      const of = (placeId: string) => msgs.find((m) => m.occasion === placeId.replaceAll("-", ""))!.id;
      return deliverAll(tx, [of(first), of(second)]);
    });
    expect(out).toEqual(["cancelled", "sent"]);
  });
});

describe("capacity (defaults rows 24, 228)", () => {
  it("counts the trial on its day: sales are stopped at the class maximum and at the room; managers pass the maximum with a reason, never the room", async () => {
    const out = await rolledBack(async (tx) => {
      // Class maximum 2, room 3: two places are taken.
      const s = await newSession(tx, { branchId: B2, max: 2, room: 3 });
      await fill(tx, B2, s.classId, s.day, 2);
      const lead = await newLead(tx, B2);
      const salesFull = await book(tx, sales(), lead, s.sessionId);
      const salesReason = await book(tx, sales(), lead, s.sessionId, { reasonCode: "manager_decision" });
      const ownerNoReason = await book(tx, owner(), lead, s.sessionId);
      const ownerReason = await book(tx, owner(), lead, s.sessionId, { reasonCode: "family_request" });
      await as(tx, owner());
      const placeAudit = (await auditsOf(tx, "trial.booked", lead))[0];
      // Now the room is full too (3 of 3).
      const lead2 = await newLead(tx, B2);
      const room = await book(tx, owner(), lead2, s.sessionId, { reasonCode: "family_request" });
      return { salesFull, salesReason, ownerNoReason, ownerReason, placeAudit, room };
    });
    expect(out.salesFull).toMatchObject({ ok: false, error: { code: "classes.class_full", meta: { count: 2, max: 2, limit: 2 } } });
    expect(out.salesReason).toMatchObject({ ok: false, error: { code: "classes.class_full" } });
    expect(out.ownerNoReason).toMatchObject({ ok: false, error: { code: "classes.override_reason_required" } });
    expect(out.ownerReason).toMatchObject({ ok: true, data: { overMaximum: true } });
    expect(out.placeAudit.data).toMatchObject({ overMaximum: true, reasonCode: "family_request" });
    expect(out.room).toMatchObject({ ok: false, error: { code: "classes.room_full", meta: { count: 3, room: 3 } } });
  });

  it("only places covering the session's day count (a trial on another day does not)", async () => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B2, max: 1, room: 5 });
      await fill(tx, B2, s.classId, "2020-01-01", 3); // other days
      const lead = await newLead(tx, B2);
      return book(tx, sales(), lead, s.sessionId);
    });
    expect(out).toMatchObject({ ok: true, data: { overMaximum: false } });
  });

  it("session or class not open: started, cancelled, finished; a booked place twice is refused", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const started = await newSession(tx, { branchId: B1, startsIn: "-1 hour" });
      const cancelled = await newSession(tx, { branchId: B1, sessionStatus: "cancelled", startsIn: "5 days" });
      const finished = await newSession(tx, { branchId: B1, classStatus: "finished", startsIn: "6 days" });
      const open = await newSession(tx, { branchId: B1 });
      const first = await book(tx, owner(), lead, open.sessionId);
      const second = await book(tx, owner(), lead, open.sessionId);
      await as(tx, owner());
      return {
        started: await book(tx, owner(), lead, started.sessionId),
        cancelled: await book(tx, owner(), lead, cancelled.sessionId),
        finished: await book(tx, owner(), lead, finished.sessionId),
        first,
        second,
        places: await placesOf(tx, lead),
      };
    });
    expect(out.started).toMatchObject({ ok: false, error: { code: "trials.session_not_open" } });
    expect(out.cancelled).toMatchObject({ ok: false, error: { code: "trials.session_not_open" } });
    expect(out.finished).toMatchObject({ ok: false, error: { code: "classes.class_closed" } });
    expect(out.first.ok).toBe(true);
    expect(out.second).toMatchObject({ ok: false, error: { code: "trials.already_booked" } });
    expect(out.places).toHaveLength(1);
  });
});

describe("student clashes (#100, AC2)", () => {
  /** A lead with a trial place in another class at the very same time. */
  async function clashing(tx: Tx, branchId: string) {
    const first = await newSession(tx, { branchId, startsIn: "3 days" });
    const second = await newSession(tx, { branchId, startsIn: "3 days" });
    const lead = await newLead(tx, branchId);
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
      values (${A.id}, ${branchId}, ${first.classId}, null, ${lead}, ${first.day}, ${first.day}, 'trial')`);
    return { first, second, lead };
  }

  it("sales are stopped with the clash details; a clash override is not theirs", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await clashing(tx, B2);
      const stopped = await book(tx, sales(), f.lead, f.second.sessionId);
      const tried = await book(tx, sales(), f.lead, f.second.sessionId, { clashOverride: { reasonCode: "family_agreed" } });
      await as(tx, owner());
      return { stopped, tried, places: await placesOf(tx, f.lead), stage: await stageOf(tx, f.lead) };
    });
    expect(out.stopped).toMatchObject({ ok: false, error: { code: "trials.clashes", details: { canOverride: false } } });
    const details = (out.stopped as unknown as { error: { details: { clashes: { kind: string; severity: string }[] } } }).error.details;
    expect(details.clashes.map((c) => `${c.kind}/${c.severity}`)).toEqual(["student/override"]);
    expect(out.tried).toMatchObject({ ok: false, error: { code: "classes.clash_override_not_allowed" } });
    expect(out.places).toHaveLength(1); // only the existing place
    expect(out.stage).toBe("enquiry");
  });

  it("a branch manager is told they may override, saves with a reason, and the override is audited", async () => {
    const out = await rolledBack(async (tx) => {
      const f = await clashing(tx, B1);
      const stopped = await book(tx, manager(), f.lead, f.second.sessionId);
      const done = await book(tx, manager(), f.lead, f.second.sessionId, { clashOverride: { reasonCode: "family_agreed" } });
      await as(tx, owner());
      const [audit] = await rows<AuditRow>(
        tx,
        sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = 'class.clash_overridden' and entity_id = ${f.second.classId}`,
      );
      return { stopped, done, audit, places: await placesOf(tx, f.lead), classId: f.second.classId };
    });
    expect(out.stopped).toMatchObject({ ok: false, error: { code: "trials.clashes", details: { canOverride: true } } });
    expect(out.done.ok).toBe(true);
    expect(out.places).toHaveLength(2);
    expect(out.audit.data).toMatchObject({ reasonCode: "family_agreed", via: "trial_booked", kinds: ["student"] });
  });
});

describe("audit entries", () => {
  it("trial.booked carries ids, the day and outcomes only (no names, no phones, no session key)", async () => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B1 });
      const lead = await newLead(tx, B1);
      const r = await book(tx, manager(), lead, s.sessionId);
      await as(tx, owner());
      return { r, audit: (await auditsOf(tx, "trial.booked", lead))[0], s, lead };
    });
    expect(out.audit).toMatchObject({ entity_type: "class_enrolment", branch_id: B1 });
    expect(Object.keys(out.audit.data).sort()).toEqual(["classId", "confirmation", "fromStage", "overMaximum", "stageMoved", "startsAt", "studentId", "trialOn"]);
    expect(out.audit.data).toMatchObject({ classId: out.s.classId, studentId: out.lead, trialOn: out.s.day, confirmation: "no_consent" });
  });
});

describe("cancel (defaults row 233)", () => {
  it("deletes the place, writes trial.cancelled, keeps the stage and files no message; a second cancel is not found", async () => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B1 });
      const lead = await newLead(tx, B1);
      await grantMessages(tx, lead);
      const booked = await book(tx, manager(), lead, s.sessionId);
      const placeId = booked.ok ? booked.data.placeId : "";
      await as(tx, manager());
      const cancelled = await cancelTrial({ tx }, manager(), { placeId });
      const again = await cancelTrial({ tx }, manager(), { placeId });
      await as(tx, owner());
      return { cancelled, again, placeId, places: await placesOf(tx, lead), stage: await stageOf(tx, lead), audit: await auditsOf(tx, "trial.cancelled", lead), msgs: await messagesOf(tx, lead), s };
    });
    expect(out.cancelled).toEqual({ ok: true, data: { placeId: out.placeId } });
    expect(out.again).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.places).toHaveLength(0);
    expect(out.stage).toBe("trial");
    expect(out.audit).toHaveLength(1);
    expect(out.audit[0]).toMatchObject({ entity_id: out.placeId, branch_id: B1 });
    expect(out.audit[0].data).toMatchObject({ classId: out.s.classId, trialOn: out.s.day });
    expect(out.msgs).toHaveLength(1); // filed at booking; the worker drops it as related_mismatch
  });

  it("is refused once attendance exists; HR, accountant and teacher get 403; sales of another branch do not find it", async () => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B1 });
      const lead = await newLead(tx, B1);
      const booked = await book(tx, owner(), lead, s.sessionId);
      const placeId = booked.ok ? booked.data.placeId : "";
      await as(tx, owner());
      const denied = {} as Record<string, unknown>;
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await as(tx, ctx(role));
        denied[role] = await refusal(cancelTrial({ tx }, ctx(role), { placeId }));
      }
      await as(tx, sales());
      const otherBranch = await cancelTrial({ tx }, sales(), { placeId });
      await as(tx, owner());
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
        values (${A.id}, ${B1}, ${s.sessionId}, ${s.classId}, ${placeId}, ${lead}, 'present')`);
      const attended = await cancelTrial({ tx }, owner(), { placeId });
      return { denied, otherBranch, attended, places: await placesOf(tx, lead) };
    });
    for (const role of ["hr", "accountant", "teacher"]) expect(out.denied[role], role).toMatchObject({ code: "auth.forbidden", permission: "leads.write" });
    expect(out.otherBranch).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.attended).toMatchObject({ ok: false, error: { code: "trials.already_attended" } });
    expect(out.places).toHaveLength(1);
  });
});

describe("listTrialSessions (AC1)", () => {
  it("lists sessions of planned or open classes of the branch with their counts and limits; filters by course; not for other roles", async () => {
    const out = await rolledBack(async (tx) => {
      const s = await newSession(tx, { branchId: B2, max: 3, room: 2 });
      await fill(tx, B2, s.classId, s.day, 2);
      const past = await newSession(tx, { branchId: B2, startsIn: "-2 hours" });
      const closed = await newSession(tx, { branchId: B2, classStatus: "finished" });
      const far = await newSession(tx, { branchId: B2, startsIn: "50 days" });
      await as(tx, sales());
      const list = await listTrialSessions(tx, sales(), { branchId: B2 });
      const wide = await listTrialSessions(tx, sales(), { branchId: B2, to: new Date(Date.now() + 55 * 86_400_000).toISOString().slice(0, 10) });
      const noCourse = await listTrialSessions(tx, sales(), { branchId: B2, courseId: "00000000-0000-4000-8000-00000000dead" });
      const bad = await listTrialSessions(tx, sales(), { branchId: B2, from: "2026-01-01", to: "2026-06-01" });
      const otherBranch = await refusal(listTrialSessions(tx, sales(), { branchId: B1 }));
      const denied: Record<string, unknown> = {};
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await as(tx, ctx(role));
        denied[role] = await refusal(listTrialSessions(tx, ctx(role), { branchId: B2 }));
      }
      return { s, past, closed, far, list, wide, noCourse, bad, otherBranch, denied };
    });
    if (!out.list.ok || !out.wide.ok) throw new Error("expected lists");
    const mine = out.list.data.items.find((i) => i.classSessionId === out.s.sessionId)!;
    expect(mine).toMatchObject({ classId: out.s.classId, courseId: starters.id, day: out.s.day, count: 2, limit: 2, full: true, maxStudents: 3, roomCapacity: 2 });
    expect(mine.teacherName).toBeTruthy();
    expect(mine.roomName).toBeTruthy();
    const ids = out.list.data.items.map((i) => i.classSessionId);
    for (const x of [out.past, out.closed, out.far]) expect(ids).not.toContain(x.sessionId);
    expect(out.wide.data.items.map((i) => i.classSessionId)).toContain(out.far.sessionId);
    expect(out.list.data.items.every((i) => i.startsAt > new Date().toISOString())).toBe(true);
    expect([...ids].length).toBe(new Set(ids).size);
    expect(out.noCourse).toMatchObject({ ok: true, data: { items: [] } });
    expect(out.bad).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(out.otherBranch).toMatchObject({ code: "auth.forbidden", permission: "classes.write" });
    for (const role of ["hr", "accountant", "teacher"]) expect(out.denied[role], role).toMatchObject({ code: "auth.forbidden" });
  });
});

describe("the attendance save moves the lead to trial done (AC4)", () => {
  /** A session that started an hour ago with only the lead's trial place; the lead in `trial`. */
  async function started(tx: Tx) {
    const s = await newSession(tx, { branchId: B1, startsIn: "-60 minutes" });
    const lead = await newLead(tx, B1, "trial");
    const [place] = await rows<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
          values (${A.id}, ${B1}, ${s.classId}, null, ${lead}, ${s.day}, ${s.day}, 'trial') returning id::text`,
    );
    return { ...s, lead, placeId: place.id };
  }
  const save = async (tx: Tx, f: { sessionId: string; lead: string }, status: string, c: StaffContext = teacher(), version: number | null = null) => {
    await as(tx, c);
    return saveAttendance({ tx, jobs: recordingJobs() }, c, { sessionId: f.sessionId, marks: [{ studentId: f.lead, status, note: null, version }] });
  };

  it("present or late by the teacher moves trial to trial done once, with lead.moved (automatic, trialPlaceId); absent or excused do not", async () => {
    const out = await rolledBack(async (tx) => {
      const r: Record<string, unknown> = {};
      for (const status of ["present", "late", "absent", "excused"]) {
        const f = await started(tx);
        const saved = await save(tx, f, status);
        const again = await save(tx, f, status, teacher(), saved.ok ? saved.data.rows[0].version : null);
        await as(tx, owner());
        r[status] = { saved, again, stage: await stageOf(tx, f.lead), moved: await auditsOf(tx, "lead.moved", f.lead), f };
      }
      return r as Record<string, { saved: { ok: boolean }; again: { ok: boolean }; stage: string; moved: AuditRow[]; f: { placeId: string } }>;
    });
    for (const status of ["present", "late"]) {
      expect(out[status].saved.ok).toBe(true);
      expect(out[status].stage).toBe("trial_done");
      expect(out[status].moved.filter((m) => m.data.toStage === "trial_done")).toHaveLength(1);
      expect(out[status].moved.at(-1)!.data).toMatchObject({ fromStage: "trial", toStage: "trial_done", automatic: true, trialPlaceId: out[status].f.placeId });
    }
    for (const status of ["absent", "excused"]) {
      expect(out[status].saved.ok).toBe(true);
      expect(out[status].stage).toBe("trial");
    }
  });

  it("does nothing when the trial stages are off; a trial place gets no absent notice", async () => {
    const out = await rolledBack(async (tx) => {
      await setSetting(tx, "leads.trial_stages", "false");
      const f = await started(tx);
      const present = await save(tx, f, "present");
      await as(tx, owner());
      const stageOff = await stageOf(tx, f.lead);
      await setSetting(tx, "leads.trial_stages", "true");
      const g = await started(tx);
      const absent = await save(tx, g, "absent");
      await as(tx, owner());
      const notices = await rows<{ n: number }>(tx, sql`select count(*)::int as n from message where related_id = ${g.sessionId} and message_type = 'absent_notice'`);
      return { present, stageOff, absent, notices: notices[0].n, stageAbsent: await stageOf(tx, g.lead) };
    });
    expect(out.present.ok).toBe(true);
    expect(out.stageOff).toBe("trial");
    expect(out.absent.ok).toBe(true);
    expect(out.notices).toBe(0);
    expect(out.stageAbsent).toBe("trial");
  });

  it("listLeadTrials derives booked, done, missed and the cancelled session, and canCancel only without a mark", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const booked = await newSession(tx, { branchId: B1 });
      const done = await newSession(tx, { branchId: B1, startsIn: "-60 minutes" });
      const missed = await newSession(tx, { branchId: B1, startsIn: "-90 minutes" });
      const gone = await newSession(tx, { branchId: B1, sessionStatus: "cancelled" });
      const ids: Record<string, string> = {};
      for (const [name, s] of [["booked", booked], ["done", done], ["missed", missed], ["gone", gone]] as const) {
        const [p] = await rows<{ id: string }>(
          tx,
          sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
              values (${A.id}, ${B1}, ${s.classId}, null, ${lead}, ${s.day}, ${s.day}, 'trial') returning id::text`,
        );
        ids[name] = p.id;
      }
      for (const [name, s, status] of [["done", done, "late"], ["missed", missed, "excused"]] as const) {
        await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
          values (${A.id}, ${B1}, ${s.sessionId}, ${s.classId}, ${ids[name]}, ${lead}, ${status})`);
      }
      const byManager = await listLeadTrials(tx, owner(), lead);
      await as(tx, manager());
      const asManager = await listLeadTrials(tx, manager(), lead);
      await as(tx, ctx("accountant"));
      const asAccountant = await listLeadTrials(tx, ctx("accountant"), lead);
      await as(tx, teacher());
      const asTeacher = await listLeadTrials(tx, teacher(), lead);
      await as(tx, ctx("hr"));
      const asHr = await listLeadTrials(tx, ctx("hr"), lead);
      return { byManager, asManager, asAccountant, asTeacher, asHr, ids };
    });
    const by = (xs: { placeId: string; state: string; canCancel: boolean }[], id: string) => xs.find((x) => x.placeId === id)!;
    expect(by(out.asManager, out.ids.booked)).toMatchObject({ state: "booked", canCancel: true, mark: null });
    expect(by(out.asManager, out.ids.done)).toMatchObject({ state: "done", canCancel: false, mark: "late" });
    expect(by(out.asManager, out.ids.missed)).toMatchObject({ state: "missed", canCancel: false, mark: "excused" });
    expect(by(out.asManager, out.ids.gone)).toMatchObject({ state: "session_cancelled", canCancel: true });
    expect(out.asManager).toHaveLength(4);
    expect(by(out.asAccountant, out.ids.booked).canCancel).toBe(false);
    expect(out.asTeacher).toEqual([]);
    expect(out.asHr).toEqual([]);
  });
});

/**
 * Removes what a committed fixture made, as the owner connection in one transaction, whatever the
 * test did before: the app role cannot delete leads, and audit_log / lead_stage_event deny DELETE
 * by policy and trigger, so those are lifted for this transaction only (a failure rolls the
 * switch back with the deletes). Nothing is swallowed: a failed purge fails the test loudly.
 */
async function purge(f: { classId: string; roomId: string; studentIds: string[] }) {
  const admin = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
  try {
    // The owner role is still bound by row security: the deletes run in the center owner's context.
    await withTenant(
      owner(),
      async (tx) => {
        const guarded = ["audit_log", "lead_stage_event"];
        const noForce = [...guarded, "lead"]; // lead: no DELETE policy for anyone
        for (const g of noForce) await tx.execute(sql.raw(`ALTER TABLE ${g} NO FORCE ROW LEVEL SECURITY`));
        for (const g of guarded) await tx.execute(sql.raw(`ALTER TABLE ${g} DISABLE TRIGGER USER`));
        const students = sql.join(f.studentIds.map((id) => sql`${id}::uuid`), sql`, `);
        await tx.execute(sql`delete from class_enrolment where class_id = ${f.classId}`);
        await tx.execute(sql`delete from audit_log where entity_id in (${f.classId}::text, ${sql.join(f.studentIds.map((id) => sql`${id}::text`), sql`, `)})`);
        await tx.execute(sql`delete from class where id = ${f.classId}`);
        await tx.execute(sql`delete from room where id = ${f.roomId}`);
        await tx.execute(sql`delete from lead_stage_event where student_id in (${students})`);
        await tx.execute(sql`delete from lead where student_id in (${students})`);
        await tx.execute(sql`delete from student where id in (${students})`);
        for (const g of guarded) await tx.execute(sql.raw(`ALTER TABLE ${g} ENABLE TRIGGER USER`));
        for (const g of noForce) await tx.execute(sql.raw(`ALTER TABLE ${g} FORCE ROW LEVEL SECURITY`));
      },
      admin.db,
    );
  } finally {
    await admin.close();
  }
}

describe("two bookings of the last seat (class row locked)", () => {
  it("one wins, the other is refused (room_full)", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    let fixture: { classId: string; roomId: string; students: string[]; sessionId: string } | null = null;
    try {
      fixture = await withTenant(
        owner(),
        async (tx) => {
          const s = await newSession(tx, { branchId: B2, max: 1, room: 1 });
          const students: string[] = [];
          for (let i = 0; i < 2; i++) {
            const [st] = await rows<{ id: string }>(
              tx,
              sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B2}, ${`TR-RACE-${tag()}`}, ${`Học Viên Tranh Chỗ ${seq} (Mẫu)`}) returning id`,
            );
            students.push(st.id);
          }
          const [r] = await rows<{ room_id: string }>(tx, sql`select room_id::text from class where id = ${s.classId}`);
          return { classId: s.classId, roomId: r.room_id, students, sessionId: s.sessionId };
        },
        pool.db,
      );
      const f = fixture;
      const first = withTenant(
        sales(),
        async (tx) => {
          const r = await placeTrial({ tx }, sales(), { classSessionId: f.sessionId, studentId: f.students[0] });
          await tx.execute(sql`select pg_sleep(0.4)`); // hold the class lock
          return r;
        },
        pool.db,
      );
      await new Promise((r) => setTimeout(r, 100));
      const second = withTenant(sales(), (tx) => placeTrial({ tx }, sales(), { classSessionId: f.sessionId, studentId: f.students[1] }), pool.db);
      const results = await Promise.all([first, second]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toMatchObject({ ok: false, error: { code: "classes.room_full" } });
    } finally {
      if (fixture) await purge({ classId: fixture.classId, roomId: fixture.roomId, studentIds: fixture.students });
      await pool.close();
    }
  });
});

describe("a booking and a concurrent lead move (lock order class, then lead)", () => {
  it("the lead is lost while the booking waits for its row: no deadlock, the booking is refused and no place stays", async () => {
    const pool = createDb(process.env.DATABASE_URL!, { max: 3 });
    let fixture: { classId: string; roomId: string; studentId: string; sessionId: string } | null = null;
    try {
      fixture = await withTenant(
        owner(),
        async (tx) => {
          const s = await newSession(tx, { branchId: B2 });
          const [r] = await rows<{ room_id: string }>(tx, sql`select room_id::text from class where id = ${s.classId}`);
          const studentId = await newLead(tx, B2);
          return { classId: s.classId, roomId: r.room_id, studentId, sessionId: s.sessionId };
        },
        pool.db,
      );
      const f = fixture;
      // The move holds the lead row (app_lead_move locks it) until it commits.
      const move = withTenant(
        owner(),
        async (tx) => {
          await tx.execute(sql`select app_lead_move(${f.studentId}::uuid, 'lost'::text, 'other'::text, null::text)`);
          await tx.execute(sql`select pg_sleep(0.6)`);
        },
        pool.db,
      );
      await new Promise((r) => setTimeout(r, 150));
      const booking = withTenant(sales(), (tx) => bookTrial({ tx, jobs: recordingJobs() }, sales(), { studentId: f.studentId, classSessionId: f.sessionId }), pool.db);
      const [, result] = await Promise.all([move, booking]);
      expect(result).toMatchObject({ ok: false, error: { code: "trials.lead_closed" } });
      const left = await withTenant(
        owner(),
        (tx) => rows<{ id: string }>(tx, sql`select id from class_enrolment where student_id = ${f.studentId}`),
        pool.db,
      );
      expect(left).toHaveLength(0);
    } finally {
      if (fixture) await purge({ classId: fixture.classId, roomId: fixture.roomId, studentIds: [fixture.studentId] });
      await pool.close();
    }
  });
});
