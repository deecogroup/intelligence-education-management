// The lesson report save files the parent message (issue #94, ADR 0011 §3d) as the APP role
// under row-level security: one `lesson_report_ready` student request per student on the
// session's roster (absent included, a student whose place ended before the session excluded)
// from the teacher's save and from the owner's or branch manager's correction (AC1, AC5), none
// again on an edit (AC2), a queue error that is not a lesson report refusal and rolls the save
// back, and the worker's side: quiet hours hold it until the next morning (AC3), missing consent
// skips it (AC4), the fake channel keeps the rendered Vietnamese text with the link redacted
// (AC6). Fixtures and saves run in rolled-back transactions on the seed center A.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { SaveLessonReportInput } from "@/features/lesson-reports/form";
import { saveLessonReport } from "@/features/lesson-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { createFakeQueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const B1 = A.branches[0].id;
const ME = A.records.schedule.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const [starters] = A.records.courses;
const portal = A.records.portalAccount;
const ROOT = "example.test";

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) });

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    ctx("owner"),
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
function recordingJobs(failOn?: { call: number; error: unknown }): JobSender & { sent: DeliverPayload[] } {
  const sent: DeliverPayload[] = [];
  let calls = 0;
  return {
    sent,
    async sendDeliver(_tx, payload) {
      if (failOn && ++calls === failOn.call) throw failOn.error;
      sent.push(payload);
    },
  };
}

const DAY = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
const MORNING = new Date(`${DAY}T03:00:00Z`); // 10:00 local
const NIGHT = new Date(`${DAY}T15:00:00Z`); // 22:00 local, quiet hours
const QUIET_END = new Date(new Date(`${DAY}T00:00:00Z`).getTime() + 86_400_000); // 07:00 local next day
function deps(tx: Tx, at = MORNING): DeliverDeps {
  return { channels: [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")], jobs: recordingJobs(), now: () => at, rootDomain: () => ROOT, db: tx as unknown as Db };
}
const deliver = (tx: Tx, id: string, at = MORNING) => deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, at));

type Fixture = { sessionId: string; roster: string[]; leftBefore: string; guardianId: string };
let seq = 0;
/**
 * As the owner: a class of the teacher login at branch 1 with a taught session that started an
 * hour ago and no report yet; roster students present (with a linked guardian and, by default,
 * consent) and absent, plus a student whose place ended the day before. With `portalStudent` the
 * first student is the seed portal account's child, so the link can be signed.
 */
async function fixture(tx: Tx, o: { consent?: boolean; portalStudent?: boolean } = {}): Promise<Fixture> {
  await as(tx, ctx("owner"));
  const code = `LRS-${++seq}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${starters.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${ME.id}, (now() - interval '20 days')::date, 12, 'open') returning id`,
  );
  const [session] = await rows<{ id: string; day: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
        values (${A.id}, ${B1}, ${c.id}, 1, now() - interval '60 minutes', now() + interval '30 minutes', ${ME.id}, 'scheduled')
        returning id, (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day`,
  );
  const students: string[] = [];
  const places: string[] = [];
  for (let i = 0; i < 3; i++) {
    let studentId: string;
    if (i === 0 && o.portalStudent) studentId = portal.studentIds[0];
    else {
      const [s] = await rows<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
            values (${A.id}, ${B1}, ${`${code}-${i}`}, ${`Học Viên Báo Cáo ${i} (Mẫu)`}, 'enrolled') returning id`,
      );
      studentId = s.id;
    }
    students.push(studentId);
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${studentId}, ${starters.id}, (now() - interval '20 days')::date) returning id`,
    );
    const left = i === 2 ? sql`${session.day}::date - 1` : sql`null`;
    const [ce] = await rows<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${B1}, ${c.id}, ${e.id}, ${studentId}, (now() - interval '20 days')::date, ${left}) returning id`,
    );
    places.push(ce.id);
  }
  for (const [i, status] of (["present", "absent"] as const).entries()) {
    await tx.execute(
      sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
          values (${A.id}, ${B1}, ${session.id}, ${c.id}, ${places[i]}, ${students[i]}, ${status})`,
    );
  }
  await tx.execute(sql`update class_session set status = 'taught', version = version + 1 where id = ${session.id}`);
  let guardianId = portal.guardianId;
  if (!o.portalStudent) {
    const [g] = await rows<{ id: string }>(
      tx,
      sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh thử (mẫu)', ${`0100${String(300000 + seq).slice(-6)}`}) returning id`,
    );
    guardianId = g.id;
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
        values (${A.id}, ${students[0]}, ${g.id}, 'other', true)`);
  }
  if (o.consent !== false) {
    await tx.execute(
      sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
          values (${A.id}, ${students[0]}, 'messages', 'granted', 'staff', 'test-94', ${ctx("owner").userId})`,
    );
  }
  return { sessionId: session.id, roster: students.slice(0, 2), leftBefore: students[2], guardianId };
}

function body(f: Fixture, over: Partial<SaveLessonReportInput> = {}): SaveLessonReportInput {
  return {
    sessionId: f.sessionId,
    syllabusLessonId: null,
    version: null,
    coverage: "full",
    topic: "Chủ đề (mẫu)",
    content: { vocabulary: "từ mới (mẫu)", grammar: "", skills: "" },
    notCovered: [],
    carryOverNote: "",
    materials: [],
    teacherNote: "",
    exercises: [],
    ...over,
  };
}
async function save(tx: Tx, f: Fixture, jobs: JobSender, c: StaffContext = ctx("teacher"), over: Partial<SaveLessonReportInput> = {}) {
  await as(tx, c);
  return saveLessonReport({ tx, jobs }, c, body(f, over));
}

type Msg = { id: string; status: string; recipient_kind: string; student_id: string; requested_by: string | null; related_id: string; rendered_text: string | null; channel: string | null };
async function messagesOf(tx: Tx, f: Fixture): Promise<Msg[]> {
  // The system actor reads no report: the report's id comes from the owner's read.
  const ids = (await reportsOf(tx, f)).map((r) => r.id);
  await as(tx, system());
  if (ids.length === 0) return [];
  return rows<Msg>(
    tx,
    sql`select id, status, recipient_kind, student_id, requested_by, related_id, rendered_text, channel
          from message
         where message_type = 'lesson_report_ready' and related_id = ${ids[0]}
         order by recipient_kind desc, created_at`,
  );
}
async function reportsOf(tx: Tx, f: Fixture) {
  await as(tx, ctx("owner"));
  return rows<{ id: string; version: number }>(tx, sql`select id, version from lesson_report where class_session_id = ${f.sessionId}`);
}

describe("the save files one request per roster student (AC1, AC5)", () => {
  it("the teacher's first save files a student request for each student on the roster, absent included, none for a student who left before", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const jobs = recordingJobs();
      const res = await save(tx, f, jobs);
      return { f, res, msgs: await messagesOf(tx, f), report: await reportsOf(tx, f), jobs: jobs.sent.length };
    });
    expect(r.res.ok).toBe(true);
    expect(r.msgs.map((m) => m.student_id).sort()).toEqual([...r.f.roster].sort());
    expect(r.msgs.map((m) => m.student_id)).not.toContain(r.f.leftBefore);
    expect(r.msgs.every((m) => m.recipient_kind === "student" && m.status === "queued" && m.rendered_text === null)).toBe(true);
    expect(r.msgs.every((m) => m.requested_by === ctx("teacher").userId && m.related_id === r.report[0].id)).toBe(true);
    expect(r.jobs).toBe(2);
  });

  it("an owner or branch manager correcting a report nobody saved before files the same requests", async () => {
    for (const role of ["owner", "branch_manager"] as const) {
      const r = await rolledBack(async (tx) => {
        const f = await fixture(tx);
        const res = await save(tx, f, recordingJobs(), ctx(role));
        return { res, msgs: await messagesOf(tx, f), f };
      });
      expect(r.res.ok, role).toBe(true);
      expect(r.msgs.map((m) => m.student_id).sort(), role).toEqual([...r.f.roster].sort());
      expect(r.msgs.every((m) => m.requested_by === ctx(role).userId), role).toBe(true);
    }
  });

  it("a student on a trial place gets none, the others on the roster still do (#313, defaults row 420)", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("owner"));
      const [s] = await rows<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
            values (${A.id}, ${B1}, ${`LRT-${seq}-${Date.now().toString(36)}`}, 'Học Viên Học Thử (Mẫu)', 'lead') returning id`,
      );
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
          select cs.tenant_id, cs.branch_id, cs.class_id, null, ${s.id}, d.day, d.day, 'trial'
            from class_session cs, lateral (select (cs.starts_at at time zone 'Asia/Ho_Chi_Minh')::date as day) d
           where cs.id = ${f.sessionId}`);
      await as(tx, ctx("teacher"));
      const roster = await rows<{ student_id: string; tag: string }>(tx, sql`select student_id::text, tag from app_session_roster(${f.sessionId}::uuid)`);
      const jobs = recordingJobs();
      const res = await save(tx, f, jobs);
      return { f, trial: s.id, roster, ok: res.ok, msgs: await messagesOf(tx, f), jobs: jobs.sent.length };
    });
    expect(r.ok).toBe(true);
    expect(r.roster).toContainEqual({ student_id: r.trial, tag: "trial" }); // still on the attendance sheet
    expect(r.msgs.map((m) => m.student_id).sort()).toEqual([...r.f.roster].sort());
    expect(r.jobs).toBe(2);
  });

  it("a refused save files nothing", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const res = await save(tx, f, recordingJobs(), ctx("teacher"), { topic: " " });
      return { res, msgs: await messagesOf(tx, f) };
    });
    expect(r.res.ok).toBe(false);
    expect(r.msgs).toHaveLength(0);
  });
});

describe("no second message on an edit or a correction (AC2)", () => {
  it("edits by the teacher and corrections by the owner and branch manager add no message", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const jobs = recordingJobs();
      const first = await save(tx, f, jobs);
      const ids = (await messagesOf(tx, f)).map((m) => m.id).sort();
      let version = first.ok ? first.data.version : -1;
      const results = [];
      for (const [i, c] of [ctx("teacher"), ctx("owner"), ctx("branch_manager")].entries()) {
        const res = await save(tx, f, jobs, c, { version, topic: `Chủ đề sửa ${i} (mẫu)` });
        if (res.ok) version = res.data.version;
        results.push(res.ok && res.data.changed);
      }
      return { ids, after: (await messagesOf(tx, f)).map((m) => m.id).sort(), results, jobs: jobs.sent.length, report: await reportsOf(tx, f) };
    });
    expect(r.results).toEqual([true, true, true]);
    expect(r.report[0].version).toBe(4);
    expect(r.ids).toHaveLength(2);
    expect(r.after).toEqual(r.ids);
    // Only the first save sends jobs: a duplicate request inserts no row, so it sends none.
    expect(r.jobs).toBe(2);
  });
});

describe("a queue error is not a lesson report refusal, and nothing is kept", () => {
  it("rethrows the queue's error as it is (even a 42501) and keeps neither the report nor a request", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const boom = Object.assign(new Error("boom in the queue"), { code: "42501" });
      let thrown: unknown;
      try {
        await save(tx, f, recordingJobs({ call: 2, error: boom }));
      } catch (e) {
        thrown = e;
      }
      return { thrown, boom, msgs: await messagesOf(tx, f), report: await reportsOf(tx, f) };
    });
    expect(r.thrown).toBe(r.boom);
    expect(r.msgs).toHaveLength(0);
    expect(r.report).toHaveLength(0);
  });
});

describe("the worker sends it (AC3, AC4, AC6)", () => {
  /** Saves as the teacher, delivers the student request (forwarded to the guardian) and returns the guardian's copy. */
  async function guardianCopy(tx: Tx, f: Fixture, at = MORNING): Promise<Msg> {
    await save(tx, f, recordingJobs());
    const [req] = (await messagesOf(tx, f)).filter((m) => m.student_id === f.roster[0]);
    await deliver(tx, req.id, at);
    return (await messagesOf(tx, f)).find((m) => m.recipient_kind === "guardian")!;
  }

  it("holds a report saved in quiet hours until 07:00 local, then sends it", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const g = await guardianCopy(tx, f, NIGHT);
      const held = await deliver(tx, g.id, NIGHT);
      const early = await deliver(tx, g.id, new Date(QUIET_END.getTime() - 60_000));
      const sent = await deliver(tx, g.id, QUIET_END);
      return { held, early, sent };
    });
    expect(r).toEqual({ held: "held_quiet_hours", early: "not_due", sent: "sent" });
  });

  it("skips it, sending nothing, when no consent to messages is recorded", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx, { consent: false });
      const g = await guardianCopy(tx, f);
      const outcome = await deliver(tx, g.id);
      return { outcome, all: await messagesOf(tx, f) };
    });
    expect(r.outcome).toBe("skipped_no_consent");
    expect(r.all.find((m) => m.recipient_kind === "guardian")).toMatchObject({ status: "skipped_no_consent", rendered_text: null });
  });

  it("through the fake channel the stored text is the Vietnamese report notice with the link redacted", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx, { portalStudent: true });
      const g = await guardianCopy(tx, f);
      const outcome = await deliver(tx, g.id);
      const row = (await messagesOf(tx, f)).find((m) => m.id === g.id)!;
      return { outcome, row };
    });
    expect(r.outcome).toBe("sent");
    expect(r.row.channel).toBe("fake");
    expect(r.row.rendered_text).toMatch(/Báo cáo buổi học lớp .* ngày \d{2}\/\d{2}\/\d{4} của học viên .* đã có trên cổng thông tin\./);
    expect(r.row.rendered_text).toContain(`https://${A.subdomain}.${ROOT}/l/***`);
  });

  it("a student who has left the center is cancelled and one whose place ended before the session gets no message (AC5)", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, f, recordingJobs());
      await as(tx, ctx("owner"));
      await tx.execute(sql`update student set status = 'left' where id = ${f.roster[1]}`);
      const reqs = await messagesOf(tx, f);
      const outcomes: Record<string, string> = {};
      for (const m of reqs) outcomes[m.student_id] = await deliver(tx, m.id);
      return { f, outcomes, reqs };
    });
    expect(r.outcomes[r.f.roster[1]]).toBe("cancelled");
    expect(r.reqs.map((m) => m.student_id)).not.toContain(r.f.leftBefore);
  });
});
