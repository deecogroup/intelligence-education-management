// Lesson report messages (issue #94, drizzle/0043_lesson_report_message.sql, ADR 0011 §3d) as
// the APP role under row-level security: the save files one student-kind `lesson_report_ready`
// request per student on the session's roster that day (absent ones too) through enqueueMessage,
// under the existing message_insert policy (teacher and owner/branch-manager correction), once
// per report and student; the worker's read returns the session the portal lesson page takes
// (class_session_id) and re-checks at send time: a student who left the center is `cancelled`,
// one whose roster entry ended before the session fails `related_mismatch`. Attacks as the
// teacher: guardian recipients, students off the class, another teacher's report, reading rows
// back, calling the worker's read. Fixtures are written in rolled-back transactions on center A.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { isPortalLinkTargetPath } from "@/lib/auth/portal/link-contract";
import type { StaffContext } from "@/lib/auth/session";
import { createFakeQueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const B1 = A.branches[0].id;
const sc = A.records.schedule;
const ME = sc.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const OTHER = sc.teachers.find((t) => t.appUserId === null && t.branchIds.includes(B1))!;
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
/** The SQLSTATE of one statement in a savepoint ("ok" if none); the transaction goes on. */
async function codeOf(tx: Tx, run: (sp: Tx) => Promise<unknown>): Promise<string> {
  try {
    await tx.transaction(async (sp) => {
      await run(sp);
    });
    return "ok";
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}
const noJobs: JobSender = { async sendDeliver() {} };

const DAY = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
const MORNING = new Date(`${DAY}T03:00:00Z`); // 10:00 local, outside quiet hours
function deps(tx: Tx): DeliverDeps {
  return { channels: [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")], jobs: noJobs, now: () => MORNING, db: tx as unknown as Db };
}

type Fixture = {
  sessionId: string;
  reportId: string;
  classId: string;
  /** On the roster that day: [present with a consenting guardian, absent]. */
  roster: string[];
  /** Was on the class until the day before the session. */
  leftBefore: string;
  /** A student of branch 1 never on this class. */
  stranger: string;
  guardianId: string;
};
let seq = 0;
/**
 * As the owner: a class of the teacher login (ME) at branch 1 with a taught session that started
 * an hour ago, attendance (present, absent) for its two roster students, a third student whose
 * roster entry ended the day before, and the lesson report of the session.
 */
async function fixture(tx: Tx, teacherId = ME.id): Promise<Fixture> {
  await as(tx, ctx("owner"));
  const code = `LRM-${++seq}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${starters.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${teacherId}, (now() - interval '20 days')::date, 12, 'open') returning id`,
  );
  const [session] = await rows<{ id: string; day: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
        values (${A.id}, ${B1}, ${c.id}, 1, now() - interval '60 minutes', now() + interval '30 minutes', ${teacherId}, 'scheduled')
        returning id, (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day`,
  );
  const students: string[] = [];
  const places: string[] = [];
  for (let i = 0; i < 4; i++) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
          values (${A.id}, ${B1}, ${`${code}-${i}`}, ${`Học Viên Báo Cáo ${i} (Mẫu)`}, 'enrolled') returning id`,
    );
    students.push(s.id);
    if (i === 3) break; // the stranger has no class place
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${s.id}, ${starters.id}, (now() - interval '20 days')::date) returning id`,
    );
    const left = i === 2 ? sql`${session.day}::date - 1` : sql`null`;
    const [ce] = await rows<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${B1}, ${c.id}, ${e.id}, ${s.id}, (now() - interval '20 days')::date, ${left}) returning id`,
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
  const [g] = await rows<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh thử (mẫu)', ${`0100${String(200000 + seq).slice(-6)}`}) returning id`,
  );
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
      values (${A.id}, ${students[0]}, ${g.id}, 'other', true)`);
  await tx.execute(
    sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
        values (${A.id}, ${students[0]}, 'messages', 'granted', 'staff', 'test-94', ${ctx("owner").userId})`,
  );
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic)
        values (${A.id}, ${B1}, ${session.id}, ${c.id}, 'Chủ đề thử (mẫu)') returning id`,
  );
  return {
    sessionId: session.id,
    reportId: r.id,
    classId: c.id,
    roster: students.slice(0, 2),
    leftBefore: students[2],
    stranger: students[3],
    guardianId: g.id,
  };
}

/** What the save does (#94 contract): one student-kind request per roster student, as `c`. */
async function enqueueForRoster(tx: Tx, f: Fixture, c: StaffContext): Promise<string[]> {
  await as(tx, c);
  const roster = await rows<{ student_id: string }>(tx, sql`select student_id from app_session_roster(${f.sessionId}::uuid)`);
  for (const { student_id } of roster) {
    await enqueueMessage(
      tx,
      c,
      { type: "lesson_report_ready", branchId: B1, studentId: student_id, recipient: { kind: "student" }, relatedId: f.reportId },
      noJobs,
    );
  }
  return roster.map((r) => r.student_id);
}

type Msg = { id: string; status: string; recipient_kind: string; student_id: string; guardian_id: string | null; requested_by: string | null; last_error_code: string | null };
async function messagesOf(tx: Tx, f: Fixture): Promise<Msg[]> {
  await as(tx, system());
  return rows<Msg>(
    tx,
    sql`select id, status, recipient_kind, student_id, guardian_id, requested_by, last_error_code from message
         where related_type = 'lesson_report' and related_id = ${f.reportId} order by recipient_kind desc, created_at`,
  );
}
type Values = { related_ok: boolean; cancelled: boolean | null; class_session_id: string | null; session_starts_at: string | null };
async function valuesOf(tx: Tx, id: string): Promise<Values | undefined> {
  await as(tx, system());
  const [v] = await rows<Values>(
    tx,
    sql`select related_ok, cancelled, class_session_id, session_starts_at::text from app_message_render_values(${id})`,
  );
  return v;
}
/** As the system actor (not checked at insert): a request for any student, e.g. one a bug filed. */
async function systemRequest(tx: Tx, f: Fixture, studentId: string): Promise<string> {
  await as(tx, system());
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
        values (${A.id}, ${B1}, 'lesson_report_ready', 'student', ${studentId}, 'lesson_report', ${f.reportId}) returning id`,
  );
  return m.id;
}

describe("enqueue on save: one request per roster student (#94 AC1, AC2, AC5)", () => {
  it("the teacher files one student request per student on the roster that day, absent ones included", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const roster = await enqueueForRoster(tx, f, ctx("teacher"));
      return { f, roster, msgs: await messagesOf(tx, f) };
    });
    expect([...r.roster].sort()).toEqual([...r.f.roster].sort());
    expect(r.roster).not.toContain(r.f.leftBefore);
    expect(r.msgs.map((m) => m.student_id).sort()).toEqual([...r.f.roster].sort());
    expect(r.msgs.every((m) => m.recipient_kind === "student" && m.status === "queued")).toBe(true);
    expect(r.msgs.every((m) => m.requested_by === ctx("teacher").userId)).toBe(true);
  });

  it("an edit by the teacher or a correction by the owner or branch manager files nothing new", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await enqueueForRoster(tx, f, ctx("teacher"));
      const first = (await messagesOf(tx, f)).map((m) => m.id).sort();
      await enqueueForRoster(tx, f, ctx("teacher"));
      await enqueueForRoster(tx, f, ctx("owner"));
      await enqueueForRoster(tx, f, ctx("branch_manager"));
      return { first, after: (await messagesOf(tx, f)).map((m) => m.id).sort() };
    });
    expect(r.first).toHaveLength(2);
    expect(r.after).toEqual(r.first);
  });

  it("an owner correction files the requests when the teacher never did (same key, one each)", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await enqueueForRoster(tx, f, ctx("owner"));
      await enqueueForRoster(tx, f, ctx("teacher"));
      return messagesOf(tx, f);
    });
    expect(r).toHaveLength(2);
    expect(r.every((m) => m.requested_by === ctx("owner").userId)).toBe(true);
  });
});

describe("what a teacher cannot do (attacks as iem_app)", () => {
  const insert = (sp: Tx, f: Fixture, o: { studentId: string; guardianId?: string | null; relatedId?: string; type?: string; relatedType?: string }) =>
    sp.execute(
      sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, requested_by)
          values (${A.id}, ${B1}, ${o.type ?? "lesson_report_ready"}, ${o.guardianId ? "guardian" : "student"}, ${o.studentId},
                  ${o.guardianId ?? null}, ${o.relatedType ?? "lesson_report"}, ${o.relatedId ?? f.reportId}, ${ctx("teacher").userId})
          on conflict do nothing`,
    );

  it("cannot address a guardian, a student off the class, or name another teacher's report", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const other = await fixture(tx, OTHER.id);
      await as(tx, ctx("teacher"));
      return {
        own: await codeOf(tx, (sp) => insert(sp, f, { studentId: f.roster[0] })),
        guardian: await codeOf(tx, (sp) => insert(sp, f, { studentId: f.roster[0], guardianId: f.guardianId })),
        stranger: await codeOf(tx, (sp) => insert(sp, f, { studentId: f.stranger })),
        othersReport: await codeOf(tx, (sp) => insert(sp, other, { studentId: other.roster[0] })),
        // The session instead of the report: the teacher may name their session, but the type names a lesson report (CHECK).
        wrongKind: await codeOf(tx, (sp) => insert(sp, f, { studentId: f.roster[0], relatedId: f.sessionId, relatedType: "class_session" })),
        readBack: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from message`))[0].n,
        workerRead: await codeOf(tx, (sp) => sp.execute(sql`select * from app_message_render_values(${f.reportId}::uuid)`)),
      };
    });
    expect(r.own).toBe("ok");
    expect(r.guardian).toBe("42501");
    expect(r.stranger).toBe("42501");
    expect(r.othersReport).toBe("42501");
    expect(r.wrongKind).toBe("23514");
    expect(r.readBack).toBe(0);
    expect(r.workerRead).toBe("42501");
  });

  it("the worker's read is for the system actor only (staff, anonymous)", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const id = await systemRequest(tx, f, f.roster[0]);
      const out: Record<string, string> = {};
      for (const [name, c] of [
        ["owner", ctx("owner")],
        ["branch_manager", ctx("branch_manager")],
        ["anonymous", anonymousContext(A.id)],
      ] as const) {
        await as(tx, c);
        out[name] = await codeOf(tx, (sp) => sp.execute(sql`select class_session_id from app_message_render_values(${id})`));
      }
      return out;
    });
    expect(r).toEqual({ owner: "42501", branch_manager: "42501", anonymous: "42501" });
  });
});

describe("the worker's read: the lesson page and the re-check at send time (#94, 0043)", () => {
  it("returns the report's session for every request and fanned-out guardian row; the path is a valid link target", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await enqueueForRoster(tx, f, ctx("teacher"));
      const [req] = (await messagesOf(tx, f)).filter((m) => m.student_id === f.roster[0]);
      const v = await valuesOf(tx, req.id);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: req.id }, deps(tx));
      const guardianRow = (await messagesOf(tx, f)).find((m) => m.recipient_kind === "guardian")!;
      const gv = await valuesOf(tx, guardianRow.id);
      // The path the worker builds; app_portal_link_create refuses a bad path with 22023 before it
      // looks for an account (this guardian has none, so no row and nothing written).
      const target = `/portal/learning/${gv!.class_session_id}?child=${f.roster[0]}`;
      await as(tx, system());
      const created = await rows<{ portal_account_id: string }>(
        tx,
        sql`select portal_account_id from app_portal_link_create(${guardianRow.id}, ${"a".repeat(64)}, ${target})`,
      );
      return { f, v, outcome, gv, target, created: created.length, req: (await messagesOf(tx, f)).find((m) => m.id === req.id)! };
    });
    expect(r.v).toMatchObject({ related_ok: true, cancelled: false, class_session_id: r.f.sessionId });
    expect(r.v!.session_starts_at).not.toBeNull();
    expect(r.outcome).toBe("forwarded");
    expect(r.req.status).toBe("forwarded");
    expect(r.gv).toMatchObject({ related_ok: true, cancelled: false, class_session_id: r.f.sessionId });
    expect(isPortalLinkTargetPath(r.target)).toBe(true);
    expect(r.created).toBe(0);
  });

  it("homework reminders also return their exercise's session; other types return none", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("owner"));
      const [x] = await rows<{ id: string }>(
        tx,
        sql`insert into exercise (tenant_id, branch_id, class_session_id, lesson_report_id, title, sort_order, due_date)
            values (${A.id}, ${B1}, ${f.sessionId}, ${f.reportId}, 'Bài tập thử (mẫu)', 1, current_date + 3) returning id`,
      );
      await as(tx, system());
      const ins = async (type: string, related: string, relatedId: string, studentId = f.roster[1]) =>
        (
          await rows<{ id: string }>(
            tx,
            sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
                values (${A.id}, ${B1}, ${type}, 'student', ${studentId}, ${related}, ${relatedId}) returning id`,
          )
        )[0].id;
      const homework = await valuesOf(tx, await ins("homework_reminder", "exercise", x.id));
      const absent = await valuesOf(tx, await ins("absent_notice", "class_session", f.sessionId));
      return { f, homework, absent };
    });
    expect(r.homework).toMatchObject({ related_ok: true, class_session_id: r.f.sessionId });
    expect(r.absent).toMatchObject({ related_ok: true, class_session_id: null });
  });

  it("a student who has left the center is cancelled, nothing fanned out or sent (AC5)", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await enqueueForRoster(tx, f, ctx("teacher"));
      const [req] = (await messagesOf(tx, f)).filter((m) => m.student_id === f.roster[0]);
      const before = await valuesOf(tx, req.id);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update student set status = 'left', leaving_reason = 'moved', version = version + 1 where id = ${f.roster[0]}`);
      const after = await valuesOf(tx, req.id);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: req.id }, deps(tx));
      return { before, after, outcome, msgs: await messagesOf(tx, f) };
    });
    expect(r.before).toMatchObject({ related_ok: true, cancelled: false });
    expect(r.after).toMatchObject({ related_ok: true, cancelled: true });
    expect(r.outcome).toBe("cancelled");
    expect(r.msgs.filter((m) => m.recipient_kind === "guardian")).toHaveLength(0);
  });

  it("a request for a student whose roster entry ended before the session fails related_mismatch (AC5)", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      // Not on app_session_roster, so the save never files it; a teacher could still, since the
      // insert check accepts any roster dates (as for class_session); the worker refuses it.
      await as(tx, ctx("teacher"));
      await enqueueMessage(
        tx,
        ctx("teacher"),
        { type: "lesson_report_ready", branchId: B1, studentId: f.leftBefore, recipient: { kind: "student" }, relatedId: f.reportId },
        noJobs,
      );
      const [req] = (await messagesOf(tx, f)).filter((m) => m.student_id === f.leftBefore);
      const v = await valuesOf(tx, req.id);
      const outcome = await deliverMessage({ tenantId: A.id, messageId: req.id }, deps(tx));
      return { v, outcome, row: (await messagesOf(tx, f)).find((m) => m.id === req.id)! };
    });
    expect(r.v).toMatchObject({ related_ok: false, class_session_id: null });
    expect(r.outcome).toBe("failed");
    expect(r.row).toMatchObject({ status: "failed", last_error_code: "related_mismatch" });
  });

  it("a roster entry that ends on the session's day or later still gets the message", async () => {
    const r = await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const id = await systemRequest(tx, f, f.roster[1]);
      await as(tx, ctx("owner"));
      await tx.execute(
        sql`update class_enrolment set left_on = (select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date from class_session where id = ${f.sessionId}),
                   version = version + 1
             where class_id = ${f.classId} and student_id = ${f.roster[1]}`,
      );
      return valuesOf(tx, id);
    });
    expect(r).toMatchObject({ related_ok: true, cancelled: false });
  });
});

describe("rollback of 0043", () => {
  it("restores the 0037 functions: no class_session_id, no lesson_report_ready rule", async () => {
    const downSql = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/down/0043_lesson_report_message.sql"), "utf8");
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: { result: string; obsolete: string } | undefined;
    try {
      await s
        .begin(async (tx) => {
          await tx.unsafe(downSql);
          const [r] = await tx<{ result: string; obsolete: string }[]>`
            select pg_get_function_result('app_message_render_values(uuid)'::regprocedure) as result,
                   pg_get_functiondef('app_message_obsolete(text, text, uuid, uuid)'::regprocedure) as obsolete`;
          out = r;
          throw new Rollback();
        })
        .catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out!.result).toMatch(/cancelled boolean\)$/);
    expect(out!.result).not.toContain("class_session_id");
    expect(out!.obsolete).not.toContain("lesson_report_ready");
  });
});
