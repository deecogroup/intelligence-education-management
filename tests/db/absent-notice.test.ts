// The absent notice (issue #98) as the APP role under row-level security, from the teacher's
// attendance save to the worker's decision: one request per student newly marked absent (AC1),
// no duplicate on a repeated save, a change to present or excused or a late absence report ends
// it `cancelled` without a send (AC2, AC3; defaults row 97), quiet hours hold it (AC4, row 2),
// missing consent skips it (AC6, row 27), and the student's recipient choice is applied (AC1).
// Fixtures are written in rolled-back transactions on the seed center A.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { AttendanceStatus, StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { saveAttendance } from "@/features/attendance/service";
import { updateStudent } from "@/features/students/service";
import type { StaffContext } from "@/lib/auth/session";
import { createFakeQueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import { ForbiddenError } from "@/lib/permissions/map";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const B1 = A.branches[0].id;
const [T1] = A.records.schedule.teachers;
const [starters] = A.records.courses;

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

function recordingJobs(): JobSender & { sent: DeliverPayload[] } {
  const sent: DeliverPayload[] = [];
  return {
    sent,
    async sendDeliver(_tx, payload) {
      sent.push(payload);
    },
  };
}

// 10:00 local (outside quiet hours) and 22:00 local (inside) two days from now: later than any send_after.
const DAY = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
const MORNING = new Date(`${DAY}T03:00:00Z`);
const NIGHT = new Date(`${DAY}T15:00:00Z`);
const QUIET_END = new Date(new Date(`${DAY}T00:00:00Z`).getTime() + 86_400_000);

function deps(tx: Tx, at = MORNING): DeliverDeps & { jobs: ReturnType<typeof recordingJobs> } {
  return {
    channels: [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")],
    jobs: recordingJobs(),
    now: () => at,
    db: tx as unknown as Db,
  };
}

type Fixture = { sessionId: string; students: string[]; guardianId: string };
let seq = 0;
/**
 * As the owner: a class of T1 with two students on its roster (the first has a linked guardian
 * with a fake phone and consent to messages), and a session that started an hour ago.
 */
async function fixture(tx: Tx, o: { consent?: boolean } = {}): Promise<Fixture> {
  await as(tx, ctx("owner"));
  const code = `ABS-${++seq}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${starters.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${T1.id}, (now() - interval '10 days')::date, 12, 'open') returning id`,
  );
  const students: string[] = [];
  for (let i = 0; i < 2; i++) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B1}, ${`${code}-${i}`}, ${`Học Viên Vắng ${i} (Mẫu)`}) returning id`,
    );
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B1}, ${s.id}, ${starters.id}, (now() - interval '10 days')::date) returning id`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
      values (${A.id}, ${B1}, ${c.id}, ${e.id}, ${s.id}, (now() - interval '10 days')::date)`);
    students.push(s.id);
  }
  const phone = `0100${String(100000 + seq).slice(-6)}`;
  const [g] = await rows<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh thử (mẫu)', ${phone}) returning id`,
  );
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
      values (${A.id}, ${students[0]}, ${g.id}, 'other', true)`);
  if (o.consent !== false) {
    await tx.execute(
      sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
          values (${A.id}, ${students[0]}, 'messages', 'granted', 'staff', 'test-98', ${ctx("owner").userId})`,
    );
  }
  const [session] = await rows<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
        values (${A.id}, ${B1}, ${c.id}, 1, now() - interval '60 minutes', now() + interval '30 minutes', ${T1.id}, 'scheduled') returning id`,
  );
  return { sessionId: session.id, students, guardianId: g.id };
}

type Mark = { studentId: string; status: AttendanceStatus; note: null; version: number | null };
const marks = (f: Fixture, s0: AttendanceStatus, s1: AttendanceStatus = "present", versions: [number | null, number | null] = [null, null]): Mark[] => [
  { studentId: f.students[0], status: s0, note: null, version: versions[0] },
  { studentId: f.students[1], status: s1, note: null, version: versions[1] },
];

/** As the teacher: saves the marks; returns the stored versions. */
async function save(tx: Tx, f: Fixture, m: Mark[], jobs: JobSender, c: StaffContext = ctx("teacher")) {
  await as(tx, c);
  const r = await saveAttendance({ tx, jobs }, c, { sessionId: f.sessionId, marks: m });
  expect(r.ok).toBe(true);
  return r.ok ? r.data.rows : [];
}
const versionsOf = (f: Fixture, r: { studentId: string; version: number }[]): [number, number] => [
  r.find((x) => x.studentId === f.students[0])!.version,
  r.find((x) => x.studentId === f.students[1])!.version,
];

type Msg = { id: string; status: string; recipient_kind: string; student_id: string; guardian_id: string | null; requested_by: string | null; rendered_text: string | null };
async function messagesOf(tx: Tx, f: Fixture): Promise<Msg[]> {
  await as(tx, system());
  return rows<Msg>(
    tx,
    sql`select id, status, recipient_kind, student_id, guardian_id, requested_by, rendered_text from message
         where related_id = ${f.sessionId} and message_type = 'absent_notice' order by recipient_kind desc, created_at`,
  );
}
const deliver = (tx: Tx, id: string, at = MORNING) => deliverMessage({ tenantId: A.id, messageId: id }, deps(tx, at));

describe("absent notice on attendance save (AC1)", () => {
  it("files one student request per absent student, none for present, and none again on a repeated save", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const jobs = recordingJobs();
      const stored = await save(tx, f, marks(f, "absent", "absent"), jobs);
      const first = await messagesOf(tx, f);
      await save(tx, f, marks(f, "absent", "absent", versionsOf(f, stored)), jobs);
      const again = await messagesOf(tx, f);
      return { f, first, again, jobs: jobs.sent.length };
    });
    expect(r.first.map((m) => m.student_id).sort()).toEqual([...r.f.students].sort());
    expect(r.first.every((m) => m.recipient_kind === "student" && m.status === "queued" && m.rendered_text === null)).toBe(true);
    expect(r.first.every((m) => m.requested_by === ctx("teacher").userId)).toBe(true);
    expect(r.again).toHaveLength(2);
    expect(r.jobs).toBe(2);
  });

  it("files nothing for present, late or excused marks", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, f, marks(f, "late", "excused"), recordingJobs());
      return messagesOf(tx, f);
    });
    expect(r).toHaveLength(0);
  });

  it("files a request when a saved mark is corrected to absent, once", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const jobs = recordingJobs();
      const stored = await save(tx, f, marks(f, "present"), jobs);
      const none = await messagesOf(tx, f);
      const v = versionsOf(f, stored);
      const again = await save(tx, f, marks(f, "absent", "present", v), jobs);
      await save(tx, f, marks(f, "absent", "present", versionsOf(f, again)), jobs);
      return { none, after: await messagesOf(tx, f), jobs: jobs.sent.length };
    });
    expect(r.none).toHaveLength(0);
    expect(r.after).toHaveLength(1);
    // The second absent save is a duplicate request: no row, so no job.
    expect(r.jobs).toBe(1);
  });

  it("a branch manager saving the sheet files the same request", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, f, marks(f, "absent"), recordingJobs(), ctx("branch_manager"));
      return messagesOf(tx, f);
    });
    expect(r).toHaveLength(1);
  });

  it("a save that is refused leaves no request", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("teacher"));
      const res = await saveAttendance({ tx, jobs: recordingJobs() }, ctx("teacher"), { sessionId: f.sessionId, marks: [marks(f, "absent")[0]] });
      return { ok: res.ok, messages: await messagesOf(tx, f) };
    });
    expect(r.ok).toBe(false);
    expect(r.messages).toHaveLength(0);
  });
});

describe("the worker sends it to the family (AC1, row 51)", () => {
  it("forwards the request to the linked guardian by default and sends the text naming the student", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, f, marks(f, "absent"), recordingJobs());
      const [req] = await messagesOf(tx, f);
      const outcome = await deliver(tx, req.id);
      const all = await messagesOf(tx, f);
      const guardianMsg = all.find((m) => m.recipient_kind === "guardian")!;
      const sent = await deliver(tx, guardianMsg.id);
      return { outcome, sent, all: await messagesOf(tx, f), f };
    });
    expect(r.outcome).toBe("forwarded");
    expect(r.sent).toBe("sent");
    const g = r.all.find((m) => m.recipient_kind === "guardian")!;
    expect(g.guardian_id).toBe(r.f.guardianId);
    expect(g.rendered_text).toContain("Học Viên Vắng 0 (Mẫu)");
  });

  it("goes to the student themselves when the choice is student only", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update student set message_recipient = 'student', phone = '0100123456' where id = ${f.students[0]}`);
      await save(tx, f, marks(f, "absent"), recordingJobs());
      const [req] = await messagesOf(tx, f);
      const outcome = await deliver(tx, req.id);
      return { outcome, all: await messagesOf(tx, f) };
    });
    expect(r.outcome).toBe("sent");
    expect(r.all).toHaveLength(1);
    expect(r.all[0]).toMatchObject({ recipient_kind: "student", status: "sent" });
  });
});

describe("the family choice both, and atomicity (review follow-ups)", () => {
  it("sends a notice to the guardian and to the student when the choice is both", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update student set message_recipient = 'both', phone = '0100123457' where id = ${f.students[0]}`);
      await save(tx, f, marks(f, "absent"), recordingJobs());
      const [req] = await messagesOf(tx, f);
      const outcome = await deliver(tx, req.id);
      const all = await messagesOf(tx, f);
      for (const m of all.filter((x) => x.status !== "sent")) await deliver(tx, m.id);
      return { outcome, all: await messagesOf(tx, f), f };
    });
    expect(r.outcome).toBe("sent");
    const kinds = r.all.map((m) => m.recipient_kind).sort();
    expect(kinds).toContain("guardian");
    expect(kinds).toContain("student");
    expect(r.all.find((m) => m.recipient_kind === "guardian")!.guardian_id).toBe(r.f.guardianId);
    expect(r.all.every((m) => m.student_id === r.f.students[0])).toBe(true);
    expect(r.all.every((m) => m.status === "sent")).toBe(true);
  });

  it("a failure after the enqueue rolls back the marks and the request, and is rethrown as is", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("teacher"));
      const boom = new Error("boom after enqueue");
      const request = {
        get requestId(): string {
          throw boom;
        },
      };
      let thrown: unknown;
      try {
        await saveAttendance({ tx, jobs: recordingJobs(), request }, ctx("teacher"), { sessionId: f.sessionId, marks: marks(f, "absent") });
      } catch (e) {
        thrown = e;
      }
      const messages = await messagesOf(tx, f);
      await as(tx, ctx("owner"));
      const stored = await rows<{ id: string }>(tx, sql`select id from attendance where class_session_id = ${f.sessionId}`);
      return { thrown, boom, messages, stored };
    });
    expect(r.thrown).toBe(r.boom);
    expect(r.messages).toHaveLength(0);
    expect(r.stored).toHaveLength(0);
  });
});

describe("no notice when the student is no longer absent (AC2, AC3; defaults row 97)", () => {
  it("cancels a pending notice when the teacher changes absent to present, and it stays cancelled when marked absent again", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const jobs = recordingJobs();
      const stored = await save(tx, f, marks(f, "absent"), jobs);
      const fixedUp = await save(tx, f, marks(f, "present", "present", versionsOf(f, stored)), jobs);
      const [req] = await messagesOf(tx, f);
      const outcome = await deliver(tx, req.id);
      await save(tx, f, marks(f, "absent", "present", versionsOf(f, fixedUp)), jobs);
      const [again] = await messagesOf(tx, f);
      const second = await deliver(tx, again.id);
      return { outcome, second, all: await messagesOf(tx, f) };
    });
    expect(r.outcome).toBe("cancelled");
    expect(r.second).toBe("not_pending");
    expect(r.all).toHaveLength(1);
    expect(r.all[0]).toMatchObject({ status: "cancelled", rendered_text: null });
  });

  it("cancels it when the mark becomes excused", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const jobs = recordingJobs();
      const stored = await save(tx, f, marks(f, "absent"), jobs);
      await save(tx, f, marks(f, "excused", "present", versionsOf(f, stored)), jobs);
      const [req] = await messagesOf(tx, f);
      return { outcome: await deliver(tx, req.id), all: await messagesOf(tx, f) };
    });
    expect(r.outcome).toBe("cancelled");
    expect(r.all[0].status).toBe("cancelled");
  });

  it("cancels it when a late absence report covers the session before it is sent", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, f, marks(f, "absent"), recordingJobs());
      await as(tx, ctx("owner"));
      await tx.execute(
        sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
            select ${A.id}, ${B1}, ${f.students[0]}, (s.starts_at at time zone t.time_zone)::date, (s.starts_at at time zone t.time_zone)::date, 'Báo muộn (mẫu)', 'staff', 'recorded'
              from class_session s join tenant t on t.id = s.tenant_id where s.id = ${f.sessionId}`,
      );
      const [req] = await messagesOf(tx, f);
      return { outcome: await deliver(tx, req.id), all: await messagesOf(tx, f) };
    });
    expect(r.outcome).toBe("cancelled");
    expect(r.all).toHaveLength(1);
    expect(r.all[0].status).toBe("cancelled");
  });

  it("cancels the guardian's copy too when the mark changes after the fan-out but before it is sent", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const jobs = recordingJobs();
      const stored = await save(tx, f, marks(f, "absent"), jobs);
      const [req] = await messagesOf(tx, f);
      await deliver(tx, req.id, NIGHT); // forwarded; the guardian's copy is held for the morning
      const guardianMsg = (await messagesOf(tx, f)).find((m) => m.recipient_kind === "guardian")!;
      const held = await deliver(tx, guardianMsg.id, NIGHT);
      await save(tx, f, marks(f, "present", "present", versionsOf(f, stored)), jobs);
      const late = await deliver(tx, guardianMsg.id, QUIET_END);
      return { held, late, all: await messagesOf(tx, f) };
    });
    expect(r.held).toBe("held_quiet_hours");
    expect(r.late).toBe("cancelled");
    expect(r.all.find((m) => m.recipient_kind === "guardian")!.status).toBe("cancelled");
  });
});

describe("quiet hours and consent (AC4, AC6)", () => {
  it("holds the notice until 07:00 local, then sends it", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, f, marks(f, "absent"), recordingJobs());
      const [req] = await messagesOf(tx, f);
      await deliver(tx, req.id, NIGHT);
      const guardianMsg = (await messagesOf(tx, f)).find((m) => m.recipient_kind === "guardian")!;
      const held = await deliver(tx, guardianMsg.id, NIGHT);
      const early = await deliver(tx, guardianMsg.id, new Date(QUIET_END.getTime() - 60_000));
      const sent = await deliver(tx, guardianMsg.id, QUIET_END);
      return { held, early, sent };
    });
    expect(r).toEqual({ held: "held_quiet_hours", early: "not_due", sent: "sent" });
  });

  it("skips the notice, sending nothing, when no consent to messages is recorded", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx, { consent: false });
      await save(tx, f, marks(f, "absent"), recordingJobs());
      const [req] = await messagesOf(tx, f);
      await deliver(tx, req.id);
      const guardianMsg = (await messagesOf(tx, f)).find((m) => m.recipient_kind === "guardian")!;
      const outcome = await deliver(tx, guardianMsg.id);
      return { outcome, all: await messagesOf(tx, f) };
    });
    expect(r.outcome).toBe("skipped_no_consent");
    expect(r.all.find((m) => m.recipient_kind === "guardian")).toMatchObject({ status: "skipped_no_consent", rendered_text: null });
  });
});

describe("the recipient choice is edited by staff who edit student records only (AC5)", () => {
  const edit = (id: string, version: number, recipient: "parent" | "student" | "both") => ({
    id, version, fullName: "Học Viên Sửa (Mẫu)", dateOfBirth: "", school: "", grade: "", level: "", learningGoal: "", leadSource: "", messageRecipient: recipient, phone: "", status: "lead",
  });

  it("a branch manager changes it with the version check; a teacher is refused", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("branch_manager"));
      const [s] = await rows<{ version: number }>(tx, sql`select version from student where id = ${f.students[0]}`);
      const stale = await updateStudent({ tx }, ctx("branch_manager"), edit(f.students[0], s.version + 1, "both"));
      const done = await updateStudent({ tx }, ctx("branch_manager"), edit(f.students[0], s.version, "both"));
      const [after] = await rows<{ message_recipient: string }>(tx, sql`select message_recipient from student where id = ${f.students[0]}`);
      await as(tx, ctx("teacher"));
      let refused = false;
      try {
        await updateStudent({ tx }, ctx("teacher"), edit(f.students[0], s.version + 1, "student"));
      } catch (e) {
        refused = e instanceof ForbiddenError;
      }
      return { stale: stale.ok ? "ok" : stale.error.code, done: done.ok, after: after.message_recipient, refused };
    });
    expect(r).toEqual({ stale: "conflict.stale", done: true, after: "both", refused: true });
  });

  it("the database refuses a teacher's direct update of the choice", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("teacher"));
      return rows<{ id: string }>(tx, sql`update student set message_recipient = 'student' where id = ${f.students[0]} returning id`);
    });
    expect(r).toHaveLength(0);
  });
});
