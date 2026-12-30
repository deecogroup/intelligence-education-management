// Migration 0037_absence_portal_notice_cancel (issues #97 and #98, ADR 0010, ADR 0011 §3b).
// #97: the portal absence form through app_portal_absence_sessions / app_portal_record_absence,
// called as the APP role in the anonymous context of a portal request: own and eligible children
// only, another family and another tenant refused, past dates and marked sessions refused, one
// report and one confirmation message per submit (a repeated submit writes nothing), the owner-
// role insert paths of absence_report and message, and the confirmation reaching the reporter.
// #98: absent notices that are no longer due (app_message_render_values.cancelled), the final
// status `cancelled`, and a teacher enqueueing the notice. Then the rollback. Every fixture is
// written as the seed owner inside a rolled-back transaction.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, contextSettings, type RequestContext } from "@/db/context";
import { MESSAGE_FINAL_STATUSES, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { MAX_ABSENCE_DAYS } from "@/features/absences/schema";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0094, REAPPLY_0094, ROLLBACK_0094 } from "./rollback-0094";
import { DOWN_0096 } from "./rollback-0096";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const userOf = (role: StaffRole, t = A) => t.users.find((x) => x.role === role)!;
const staff = (role: StaffRole, t = A): RequestContext => {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const ownerCtx = (t = A) => staff("owner", t);
const anon = (t = A) => anonymousContext(t.id);
const system = (t = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const REASON = "Bé bị sốt (mẫu)";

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

type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>, c: RequestContext = ownerCtx()): Promise<void> {
  try {
    await withTenant(
      c,
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
/** The SQLSTATE of one statement inside a transaction that goes on afterwards ("ok" if none). */
async function codeOf(tx: Tx, q: Q): Promise<string> {
  await tx.execute(sql`savepoint s`);
  try {
    await tx.execute(q);
    await tx.execute(sql`release savepoint s`);
    return "ok";
  } catch (e) {
    await tx.execute(sql`rollback to savepoint s`);
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0108${String(++phoneSeq).padStart(6, "0")}`;

type Fixture = {
  /** Tenant-local today. */
  today: string;
  guardianId: string;
  guardianAccount: string;
  studentAccount: string;
  /** Child of the guardian, on the class roster since long ago. */
  an: string;
  /** Child of the guardian who left the class yesterday: no sessions ahead. */
  binh: string;
  /** Classmate of another family (no link to the guardian). */
  cuong: string;
  /** Adult student with their own account, on the roster. */
  dung: string;
  classId: string;
  /** Sessions of the class at 10:00 local: today+1, today+2 (cancelled), today+3, today+40. */
  s1: string;
  sCancelled: string;
  s3: string;
  s40: string;
  /** Session of the class today that has already started (one minute ago, or at local midnight
   *  just after it): starts_at <= now() for the whole test transaction. */
  sToday: string;
  roster: Map<string, string>;
};

let fixtureNo = 0;
async function fixture(tx: Tx): Promise<Fixture> {
  await setRequestContext(tx, ownerCtx());
  const tag = `PA-${++fixtureNo}-${randomUUID().slice(0, 6)}`;
  const { today, tz } = await one<{ today: string; tz: string }>(
    tx,
    sql`select (now() at time zone time_zone)::date::text as today, time_zone as tz from tenant`,
  );
  const classId = (
    await one<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
          values (${A.id}, ${B1}, ${COURSE.id}, ${tag}, ${`Lớp ${tag} (Mẫu)`}, '2020-01-01', 12, 'open') returning id`,
    )
  ).id;
  const student = async (name: string, adultPhone?: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
            values (${A.id}, ${B1}, ${`PA-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name},
                    ${adultPhone ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`},
                    ${adultPhone ?? null}, ${adultPhone ? true : false}) returning id`,
      )
    ).id;
  const roster = new Map<string, string>();
  const join = async (s: string, joined: string, left: string | null = null) => {
    const e = await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${s}, ${COURSE.id}, ${joined}::date) returning id`,
    );
    const ce = await one<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${B1}, ${classId}, ${e.id}, ${s}, ${joined}::date, ${left}::date) returning id`,
    );
    roster.set(s, ce.id);
  };
  const an = await student("Nguyễn Văn An Báo Nghỉ (Mẫu)");
  const binh = await student("Nguyễn Thị Bình Báo Nghỉ (Mẫu)");
  const cuong = await student("Lê Văn Cường Nhà Khác (Mẫu)");
  const dungPhone = newPhone();
  const dung = await student("Phạm Học Viên Dũng (Mẫu)", dungPhone);
  await join(an, "2020-01-01");
  await join(binh, "2020-01-01", addDays(today, -1));
  await join(cuong, "2020-01-01");
  await join(dung, "2020-01-01");

  const guardianPhone = newPhone();
  const guardian = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Báo Nghỉ (Mẫu)', ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
                         values (${A.id}, ${s}, ${guardian.id}, 'mother')`);
  }
  const ga = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${guardian.id}, ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${ga.id}, ${s})`);
  }
  const sa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${dung}, ${dungPhone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${sa.id}, ${dung})`);

  const session = async (seq: number, day: string, status: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
            values (${A.id}, ${B1}, ${classId}, ${seq}, (${day}::date + time '10:00') at time zone ${tz},
                    (${day}::date + time '11:30') at time zone ${tz}, ${status}) returning id`,
      )
    ).id;
  const sToday = (
    await one<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
          select ${A.id}, ${B1}, ${classId}, 1, x.at, x.at + interval '90 minutes', 'scheduled'
            from (select greatest((${today}::date + time '00:00') at time zone ${tz}, now() - interval '1 minute') as at) x
          returning id`,
    )
  ).id;
  const s1 = await session(2, addDays(today, 1), "scheduled");
  const sCancelled = await session(3, addDays(today, 2), "cancelled");
  const s3 = await session(4, addDays(today, 3), "scheduled");
  const s40 = await session(5, addDays(today, 40), "scheduled");
  await setRequestContext(tx, anon());
  return {
    today,
    guardianId: guardian.id,
    guardianAccount: ga.id,
    studentAccount: sa.id,
    an,
    binh,
    cuong,
    dung,
    classId,
    s1,
    sCancelled,
    s3,
    s40,
    sToday,
    roster,
  };
}

/** As the owner: a mark for the student on a session of the fixture class. */
async function mark(tx: Tx, f: Fixture, sessionId: string, studentId: string, status: string) {
  await setRequestContext(tx, ownerCtx());
  await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                       values (${A.id}, ${B1}, ${sessionId}, ${f.classId}, ${f.roster.get(studentId)!}, ${studentId}, ${status})
                       on conflict (tenant_id, class_session_id, student_id) do update set status = excluded.status`);
}

type SessionRow = { class_session_id: string; class_name: string; session_day: string; status: string; attendance_taken: boolean; started: boolean };
const sessions = (tx: Tx, account: string, student: string, from: string, to: string) =>
  rows<SessionRow>(
    tx,
    sql`select class_session_id, class_name, session_day::text, status, attendance_taken, started
          from app_portal_absence_sessions(${account}, ${student}, ${from}::date, ${to}::date)`,
  );
type Recorded = { outcome: string; absence_report_id: string | null; branch_id: string | null; class_session_ids: string[]; message_ids: string[] };
const record = (tx: Tx, account: string, student: string, from: string, to: string, reason: string | null = REASON) =>
  one<Recorded>(
    tx,
    sql`select outcome, absence_report_id, branch_id, class_session_ids, message_ids
          from app_portal_record_absence(${account}, ${student}, ${from}::date, ${to}::date, ${reason})`,
  );
/**
 * As the owner: a student with their own portal account, on the fixture class roster, linked to
 * the fixture guardian and to a second guardian, with portal consent from the fixture guardian
 * (a minor needs it, ADR 0010). dob: an ISO date or null (unknown). Returns to the anonymous context.
 */
async function ownAccountStudent(tx: Tx, f: Fixture, dob: string | null) {
  await setRequestContext(tx, ownerCtx());
  const phone = newPhone();
  const { id } = await one<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
        values (${A.id}, ${B1}, ${`PA-${randomUUID().slice(0, 8)}`}, 'enrolled', 'Trần Em Tự Báo (Mẫu)', ${dob}::date, ${phone}, true)
        returning id`,
  );
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
        values (${A.id}, ${B1}, ${id}, ${COURSE.id}, '2020-01-01') returning id`,
  );
  const ce = await one<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B1}, ${f.classId}, ${e.id}, ${id}, '2020-01-01') returning id`,
  );
  f.roster.set(id, ce.id);
  const other = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Bố Em Tự Báo (Mẫu)', ${newPhone()}) returning id`,
  );
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
                       values (${A.id}, ${id}, ${f.guardianId}, 'mother', true), (${A.id}, ${id}, ${other.id}, 'father', false)`);
  await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
                       values (${A.id}, ${id}, ${f.guardianId}, 'portal', 'granted', 'staff', ${userOf("owner").id})`);
  const acc = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${id}, ${phone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc.id}, ${id})`);
  await setRequestContext(tx, anon());
  return { student: id, account: acc.id, otherGuardian: other.id };
}

/** As the owner (sees every report and message of the branch). */
async function written(tx: Tx, studentId: string) {
  await setRequestContext(tx, ownerCtx());
  const reports = await rows<Record<string, unknown>>(
    tx,
    sql`select id, branch_id, from_date::text, to_date::text, class_session_id, reason, source, status, recorded_by, portal_account_id
          from absence_report where student_id = ${studentId} and source = 'portal' order by created_at, id`,
  );
  const messages = await rows<Record<string, unknown>>(
    tx,
    sql`select id, branch_id, message_type, recipient_kind, guardian_id, related_type, related_id, occasion, params, status,
               requested_by, attempts, rendered_text
          from message where student_id = ${studentId} and message_type = 'absence_confirmation' order by created_at, id`,
  );
  await setRequestContext(tx, anon());
  return { reports, messages };
}

describe("app_portal_absence_sessions (#97 AC2, AC4)", () => {
  it("lists the child's sessions of the dates on the roster, not cancelled, with whether attendance is taken", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await mark(tx, f, f.sToday, f.an, "present");
      await setRequestContext(tx, anon());
      const r = await sessions(tx, f.guardianAccount, f.an, f.today, addDays(f.today, 3));
      expect(r.map((x) => [x.class_session_id, x.session_day, x.status, x.attendance_taken, x.started])).toEqual([
        [f.sToday, f.today, "scheduled", true, true],
        [f.s1, addDays(f.today, 1), "scheduled", false, false],
        [f.s3, addDays(f.today, 3), "scheduled", false, false],
      ]);
      expect(r[0].class_name).toMatch(/^Lớp PA-/);
      // A day without sessions (AC2: the form shows its message).
      expect(await sessions(tx, f.guardianAccount, f.an, addDays(f.today, 4), addDays(f.today, 5))).toEqual([]);
      // Binh left the class yesterday: no session ahead.
      expect(await sessions(tx, f.guardianAccount, f.binh, f.today, addDays(f.today, 3))).toEqual([]);
    });
  });

  it("is empty for another family's child, another account's student, and another tenant", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const range = [f.today, addDays(f.today, 3)] as const;
      expect(await sessions(tx, f.guardianAccount, f.cuong, ...range)).toEqual([]);
      expect(await sessions(tx, f.guardianAccount, f.dung, ...range)).toEqual([]);
      // AC5: a student account sees itself only.
      expect((await sessions(tx, f.studentAccount, f.dung, ...range)).length).toBe(3);
      expect(await sessions(tx, f.studentAccount, f.an, ...range)).toEqual([]);
      await setRequestContext(tx, anon(B));
      expect(await sessions(tx, f.guardianAccount, f.an, ...range)).toEqual([]);
    });
  });

  it("refuses a reversed or longer than 62-day range (22023) and every non-anonymous context (42501)", async () => {
    expect(MAX_ABSENCE_DAYS).toBe(62);
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const q = (from: string, to: string) => sql`select * from app_portal_absence_sessions(${f.guardianAccount}, ${f.an}, ${from}::date, ${to}::date)`;
      expect(await codeOf(tx, q(f.today, addDays(f.today, 61)))).toBe("ok");
      expect(await codeOf(tx, q(f.today, addDays(f.today, 62)))).toBe("22023");
      expect(await codeOf(tx, q(f.today, addDays(f.today, -1)))).toBe("22023");
      for (const c of [ownerCtx(), staff("teacher"), system()]) {
        await setRequestContext(tx, c);
        expect(await codeOf(tx, q(f.today, f.today))).toBe("42501");
      }
    });
  });
});

describe("app_portal_record_absence (#97 AC3-AC5)", () => {
  it("records one portal report and one confirmation to the parent; the teacher's sheet pre-marks it", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 3));
      expect(r).toMatchObject({ outcome: "recorded", branch_id: B1, class_session_ids: [f.s1, f.s3] });
      expect(r.message_ids).toHaveLength(1);
      const w = await written(tx, f.an);
      expect(w.reports).toEqual([
        {
          id: r.absence_report_id,
          branch_id: B1,
          from_date: addDays(f.today, 1),
          to_date: addDays(f.today, 3),
          class_session_id: null,
          reason: REASON,
          source: "portal",
          status: "recorded",
          recorded_by: null,
          portal_account_id: f.guardianAccount,
        },
      ]);
      expect(w.messages).toEqual([
        {
          id: r.message_ids[0],
          branch_id: B1,
          message_type: "absence_confirmation",
          recipient_kind: "guardian",
          guardian_id: f.guardianId,
          related_type: "absence_report",
          related_id: r.absence_report_id,
          occasion: "",
          params: {},
          status: "queued",
          requested_by: null,
          attempts: 0,
          rendered_text: null,
        },
      ]);
      // The teacher's excused pre-fill (app_session_absences, 0022) sees the portal report.
      await setRequestContext(tx, ownerCtx());
      const pre = await rows<{ student_id: string; absence_report_id: string; status: string; reason: string }>(
        tx,
        sql`select student_id, absence_report_id, status, reason from app_session_absences(${f.s3})`,
      );
      expect(pre).toEqual([{ student_id: f.an, absence_report_id: r.absence_report_id, status: "recorded", reason: REASON }]);
    });
  });

  it("a repeated submit writes nothing new (already_recorded); other dates or another reason are a new report", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const first = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 1));
      const again = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 1));
      expect(again).toEqual({
        outcome: "already_recorded",
        absence_report_id: first.absence_report_id,
        branch_id: B1,
        class_session_ids: [f.s1],
        message_ids: [],
      });
      expect((await written(tx, f.an)).messages.length).toBe(1);
      // Not merged (defaults row 88): an overlapping range is its own report with its own confirmation.
      const other = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 3), "Đi du lịch (mẫu)");
      expect(other.outcome).toBe("recorded");
      const w = await written(tx, f.an);
      expect(w.reports.length).toBe(2);
      // One transaction: equal created_at, so compare as sets.
      expect(w.messages.map((m) => m.related_id).sort()).toEqual([first.absence_report_id, other.absence_report_id].sort());
      // A repeat after the teacher marked the session is still the same report, not session_marked.
      await mark(tx, f, f.s1, f.an, "excused");
      await setRequestContext(tx, anon());
      expect((await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 1))).outcome).toBe("already_recorded");
    });
  });

  it("refuses another family's child, a stale or disabled account and another tenant (not_found), writing nothing", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const day = addDays(f.today, 1);
      expect((await record(tx, f.guardianAccount, f.cuong, day, day)).outcome).toBe("not_found");
      expect((await record(tx, f.guardianAccount, f.dung, day, day)).outcome).toBe("not_found");
      expect((await record(tx, f.studentAccount, f.an, day, day)).outcome).toBe("not_found");
      expect((await record(tx, randomUUID(), f.an, day, day)).outcome).toBe("not_found");
      await setRequestContext(tx, anon(B));
      expect((await record(tx, f.guardianAccount, f.an, day, day)).outcome).toBe("not_found");
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${f.guardianAccount}`);
      await setRequestContext(tx, anon());
      expect((await record(tx, f.guardianAccount, f.an, day, day)).outcome).toBe("not_found");
      for (const s of [f.an, f.cuong, f.dung]) expect(await written(tx, s)).toEqual({ reports: [], messages: [] });
    });
  });

  it("refuses a start before today (in_past), a bad range (invalid_range) and a blank reason (22023)", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      expect((await record(tx, f.guardianAccount, f.an, addDays(f.today, -1), addDays(f.today, 1))).outcome).toBe("in_past");
      expect((await record(tx, f.guardianAccount, f.an, addDays(f.today, 2), addDays(f.today, 1))).outcome).toBe("invalid_range");
      expect((await record(tx, f.guardianAccount, f.an, f.today, addDays(f.today, 62))).outcome).toBe("invalid_range");
      // Blank: white space, control, zero-width and other invisible characters only.
      for (const reason of [null, "", "   ", "x".repeat(501), "\u200b\u200c\u200d", "\u00a0\u3000\t\n", "\ufeff\u2060\u202f", "\u200e\u2028"]) {
        expect(
          await codeOf(tx, sql`select * from app_portal_record_absence(${f.guardianAccount}, ${f.an}, ${f.today}::date, ${f.today}::date, ${reason})`),
        ).toBe("22023");
      }
      expect(await written(tx, f.an)).toEqual({ reports: [], messages: [] });
      // A Vietnamese letter with invisible characters around it is a reason.
      expect((await record(tx, f.guardianAccount, f.an, addDays(f.today, 3), addDays(f.today, 3), "\u200bố\u00a0")).outcome).toBe("recorded");
      // Today itself is allowed while today's session has not started yet.
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update class_session set room_id = null, starts_at = now() + interval '1 minute', ends_at = now() + interval '91 minutes'
                            where id = ${f.sToday}`);
      await setRequestContext(tx, anon());
      expect((await record(tx, f.guardianAccount, f.an, f.today, f.today)).outcome).toBe("recorded");
    });
  });

  it("refuses dates with a session that has already started (session_started), naming it; a repeat stays already_recorded", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      // Today's class is running (or over) and the teacher has not marked it yet.
      expect(await record(tx, f.guardianAccount, f.an, f.today, addDays(f.today, 3))).toEqual({
        outcome: "session_started",
        absence_report_id: null,
        branch_id: null,
        class_session_ids: [f.sToday],
        message_ids: [],
      });
      expect(await written(tx, f.an)).toEqual({ reports: [], messages: [] });
      // The form lists it as started.
      expect((await sessions(tx, f.guardianAccount, f.an, f.today, f.today)).map((x) => x.started)).toEqual([true]);
      // From tomorrow on is fine.
      const r = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 3));
      expect(r.outcome).toBe("recorded");
      // A report that is no longer `recorded` is not a repeat: the same submit records anew.
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update absence_report set status = 'needs_review' where id = ${r.absence_report_id}`);
      await setRequestContext(tx, anon());
      const again = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 3));
      expect(again.outcome).toBe("recorded");
      expect(again.absence_report_id).not.toBe(r.absence_report_id);
    });
  });

  it("refuses dates with a session the teacher already marked (session_marked), naming it", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await mark(tx, f, f.sToday, f.an, "absent");
      await setRequestContext(tx, anon());
      expect(await record(tx, f.guardianAccount, f.an, f.today, addDays(f.today, 3))).toEqual({
        outcome: "session_marked",
        absence_report_id: null,
        branch_id: null,
        class_session_ids: [f.sToday],
        message_ids: [],
      });
      expect(await written(tx, f.an)).toEqual({ reports: [], messages: [] });
      // Another child's mark does not matter.
      await mark(tx, f, f.s1, f.cuong, "present");
      await setRequestContext(tx, anon());
      expect((await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 1))).outcome).toBe("recorded");
    });
  });

  it("a student account reports for itself; the confirmation is a student-kind message", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await record(tx, f.studentAccount, f.dung, addDays(f.today, 1), addDays(f.today, 40));
      expect(r).toMatchObject({ outcome: "recorded", class_session_ids: [f.s1, f.s3, f.s40] });
      const w = await written(tx, f.dung);
      expect(w.reports[0]).toMatchObject({ portal_account_id: f.studentAccount, source: "portal" });
      expect(w.messages).toEqual([expect.objectContaining({ recipient_kind: "student", guardian_id: null, related_id: r.absence_report_id })]);
    });
  });

  it("refuses every non-anonymous context (42501)", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      for (const c of [ownerCtx(), staff("sales"), staff("teacher"), system()]) {
        await setRequestContext(tx, c);
        expect(
          await codeOf(tx, sql`select * from app_portal_record_absence(${f.guardianAccount}, ${f.an}, ${f.today}::date, ${f.today}::date, ${REASON})`),
        ).toBe("42501");
      }
    });
  });
});

describe("insert paths of absence_report and message (#97)", () => {
  it("the app role's anonymous context still writes and reads neither table", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      expect(
        await codeOf(
          tx,
          sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status, portal_account_id)
              values (${A.id}, ${B1}, ${f.an}, ${f.today}::date, ${f.today}::date, ${REASON}, 'portal', 'recorded', ${f.guardianAccount})`,
        ),
      ).toBe("42501");
      await record(tx, f.guardianAccount, f.an, f.today, f.today);
      const [{ r, m }] = await rows<{ r: number; m: number }>(
        tx,
        sql`select (select count(*)::int from absence_report) as r, (select count(*)::int from message) as m`,
      );
      expect({ r, m }).toEqual({ r: 0, m: 0 });
    });
  });

  it("staff no longer insert `portal` reports themselves (they record `staff` ones)", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await setRequestContext(tx, ownerCtx());
      const insert = (source: string, account: string | null) =>
        sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status, portal_account_id)
            values (${A.id}, ${B1}, ${f.an}, ${f.today}::date, ${f.today}::date, ${REASON}, ${source}, 'recorded', ${account})`;
      expect(await codeOf(tx, insert("portal", f.guardianAccount))).toBe("42501");
      expect(await codeOf(tx, insert("staff", null))).toBe("ok");
    });
  });

  it("the owner role's anonymous context inserts only a portal report of a linked active account and its confirmation", async () => {
    // As a definer would: the owner role in the anonymous context of tenant A.
    const settings = contextSettings(anon());
    const out: Record<string, string> = {};
    try {
      await owner.begin(async (tx) => {
        const setCtx = async (s: Record<string, string>) => {
          for (const [k, v] of Object.entries(s)) await tx`select set_config(${k}, ${v}, true)`;
        };
        // Fixture as the owner user.
        await setCtx(contextSettings(ownerCtx()));
        const [fx] = await tx<{ student: string; other: string; account: string; guardian: string }[]>`
          select pas.student_id as student, pa.id as account, pa.guardian_id as guardian,
                 (select s.id from student s where s.branch_id = ${B1} and s.id <> pas.student_id
                   and not exists (select 1 from portal_account_student x where x.portal_account_id = pa.id and x.student_id = s.id)
                   order by s.id limit 1) as other
            from portal_account pa join portal_account_student pas on pas.portal_account_id = pa.id
            join student st on st.id = pas.student_id and st.branch_id = ${B1}
           where pa.kind = 'guardian' and pa.status = 'active' order by 1 limit 1`;
        await setCtx(settings);
        const attempt = async (key: string, q: () => Promise<unknown>) => {
          await tx`savepoint s`;
          try {
            await q();
            out[key] = "ok";
            await tx`release savepoint s`;
          } catch (e) {
            out[key] = (e as { code?: string }).code ?? "unknown";
            await tx`rollback to savepoint s`;
          }
        };
        const report = (id: string, student: string, extra: { source?: string; session?: string | null; status?: string } = {}) =>
          tx`insert into absence_report (id, tenant_id, branch_id, student_id, from_date, to_date, class_session_id, reason, source, status, portal_account_id)
             values (${id}, ${A.id}, ${B1}, ${student}, '2099-01-01', '2099-01-01', ${extra.session ?? null}, ${REASON},
                     ${extra.source ?? "portal"}, ${extra.status ?? "recorded"}, ${fx.account})`;
        const ok = randomUUID();
        await attempt("linked", () => report(ok, fx.student));
        await attempt("notLinked", () => report(randomUUID(), fx.other));
        await attempt("needsReview", () => report(randomUUID(), fx.student, { status: "needs_review" }));
        const msg = (type: string, kind: string, guardian: string | null, related: string) =>
          tx`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
             values (${A.id}, ${B1}, ${type}, ${kind}, ${fx.student}, ${guardian}, ${type === "absence_confirmation" ? "absence_report" : "student"}, ${related})`;
        await attempt("confirmation", () => msg("absence_confirmation", "guardian", fx.guardian, ok));
        await attempt("otherRecipient", () => msg("absence_confirmation", "student", null, ok));
        await attempt("otherType", () => msg("consent_request", "guardian", fx.guardian, fx.student));
        await attempt(
          "withParams",
          () => tx`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, params)
                   values (${A.id}, ${B1}, 'absence_confirmation', 'guardian', ${fx.student}, ${fx.guardian}, 'absence_report', ${ok}, '{"x": "y"}')`,
        );
        await attempt("update", () => tx`update absence_report set reason = 'x' where id = ${ok}`);
        const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from absence_report where id = ${ok}`;
        out.updated = String(n);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(out).toEqual({
      linked: "ok",
      notLinked: "42501",
      needsReview: "42501",
      confirmation: "ok",
      otherRecipient: "42501",
      otherType: "42501",
      withParams: "42501",
      // No update policy for the anonymous actor: the row is filtered out, nothing changes.
      update: "ok",
      updated: "1",
    });
  });

  it("the owner role's anonymous context writes a parent's copy only for a minor's own report, to a linked parent", async () => {
    const out: Record<string, string> = {};
    try {
      await owner.begin(async (tx) => {
        const setCtx = async (s: Record<string, string>) => {
          for (const [k, v] of Object.entries(s)) await tx`select set_config(${k}, ${v}, true)`;
        };
        await setCtx(contextSettings(ownerCtx()));
        const g = async (name: string) =>
          (await tx<{ id: string }[]>`insert into guardian (tenant_id, full_name, phone) values (${A.id}, ${name}, ${newPhone()}) returning id`)[0].id;
        const linked = await g("Mẹ Được Báo (Mẫu)");
        const unlinked = await g("Người Lạ (Mẫu)");
        const own = async (dob: string) => {
          const phone = newPhone();
          const [st] = await tx<{ id: string }[]>`
            insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
            values (${A.id}, ${B1}, ${`PA-${randomUUID().slice(0, 8)}`}, 'enrolled', 'Học Viên Tự Báo (Mẫu)', ${dob}::date, ${phone}, true)
            returning id`;
          await tx`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${st.id}, ${linked}, 'mother')`;
          await tx`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
                   values (${A.id}, ${st.id}, ${linked}, 'portal', 'granted', 'staff', ${userOf("owner").id})`;
          const [pa] = await tx<{ id: string }[]>`
            insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${st.id}, ${phone}) returning id`;
          await tx`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${pa.id}, ${st.id})`;
          return { student: st.id, account: pa.id };
        };
        const minor = await own("2020-01-01");
        const adult = await own("2000-01-01");
        await setCtx(contextSettings(anon()));
        const attempt = async (key: string, q: () => Promise<unknown>) => {
          await tx`savepoint s`;
          try {
            await q();
            out[key] = "ok";
            await tx`release savepoint s`;
          } catch (e) {
            out[key] = (e as { code?: string }).code ?? "unknown";
            await tx`rollback to savepoint s`;
          }
        };
        const report = async (x: { student: string; account: string }) => {
          const id = randomUUID();
          await tx`insert into absence_report (id, tenant_id, branch_id, student_id, from_date, to_date, reason, source, status, portal_account_id)
                   values (${id}, ${A.id}, ${B1}, ${x.student}, '2099-01-01', '2099-01-01', ${REASON}, 'portal', 'recorded', ${x.account})`;
          return id;
        };
        const msg = (student: string, kind: string, guardian: string | null, related: string) =>
          tx`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
             values (${A.id}, ${B1}, 'absence_confirmation', ${kind}, ${student}, ${guardian}, 'absence_report', ${related})`;
        const rm = await report(minor);
        const ra = await report(adult);
        await attempt("minorSelf", () => msg(minor.student, "student", null, rm));
        await attempt("minorLinkedParent", () => msg(minor.student, "guardian", linked, rm));
        await attempt("minorUnlinkedGuardian", () => msg(minor.student, "guardian", unlinked, rm));
        await attempt("adultSelf", () => msg(adult.student, "student", null, ra));
        await attempt("adultParent", () => msg(adult.student, "guardian", linked, ra));
        // Eligibility in the report policy: a minor whose portal consent is withdrawn.
        await setCtx(contextSettings(ownerCtx()));
        await tx`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id, note)
                 values (${A.id}, ${minor.student}, ${linked}, 'portal', 'withdrawn', 'staff', ${userOf("owner").id}, 'Ghi chú mẫu (FAKE)')`;
        await setCtx(contextSettings(anon()));
        await attempt("noLongerEligible", () => report(minor));
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(out).toEqual({
      minorSelf: "ok",
      minorLinkedParent: "ok",
      minorUnlinkedGuardian: "42501",
      adultSelf: "ok",
      adultParent: "42501",
      noLongerEligible: "42501",
    });
  });
});

describe("delivering the confirmation (#97 AC3)", () => {
  type Facts = { recipient_allowed: boolean; phone: string | null; linked: boolean };
  const facts = (tx: Tx, id: string) =>
    one<Facts>(tx, sql`select recipient_allowed, phone, linked from app_message_recipient(${id})`);
  const guardians = (tx: Tx, id: string) =>
    rows<{ guardian_id: string }>(tx, sql`select guardian_id from app_message_family_guardians(${id})`).then((r) => r.map((x) => x.guardian_id));

  it("reaches the reporting parent whatever the child's recipient choice, and renders the dates", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 3));
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update student set message_recipient = 'student' where id = ${f.an}`);
      await setRequestContext(tx, system());
      expect(await facts(tx, r.message_ids[0])).toMatchObject({ recipient_allowed: true, linked: true });
      const v = await one<Record<string, unknown>>(
        tx,
        sql`select related_ok, cancelled, absence_from::text, absence_to::text, student_name
              from app_message_render_values(${r.message_ids[0]})`,
      );
      expect(v).toEqual({ related_ok: true, cancelled: false, absence_from: addDays(f.today, 1), absence_to: addDays(f.today, 3), student_name: "Nguyễn Văn An Báo Nghỉ (Mẫu)" });
      // Control: a staff-requested confirmation follows the choice as before.
      await setRequestContext(tx, ownerCtx());
      const staffReport = await one<{ id: string }>(
        tx,
        sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
            values (${A.id}, ${B1}, ${f.an}, ${addDays(f.today, 5)}::date, ${addDays(f.today, 5)}::date, ${REASON}, 'staff', 'recorded') returning id`,
      );
      const id = randomUUID();
      await tx.execute(sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, requested_by)
                           values (${id}, ${A.id}, ${B1}, 'absence_confirmation', 'guardian', ${f.an}, ${f.guardianId}, 'absence_report', ${staffReport.id}, ${userOf("owner").id})`);
      await setRequestContext(tx, system());
      expect(await facts(tx, id)).toMatchObject({ recipient_allowed: false, phone: null });
    });
  });

  it("a student's own report is confirmed to the student, not fanned out to the parents", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
                           values (${A.id}, ${f.dung}, ${f.guardianId}, 'mother')`);
      await setRequestContext(tx, anon());
      const r = await record(tx, f.studentAccount, f.dung, addDays(f.today, 1), addDays(f.today, 1));
      await setRequestContext(tx, system());
      // message_recipient defaults to `parent`, which would forward a student-kind request.
      expect(await guardians(tx, r.message_ids[0])).toEqual([]);
      expect(await facts(tx, r.message_ids[0])).toMatchObject({ recipient_allowed: true, linked: true });
    });
  });
  it("a minor's own report is also confirmed to every linked parent, whatever the recipient choice (defaults row 97)", async () => {
    for (const dob of ["minor", "unknown", "18 today"] as const) {
      await inRolledBack(async (tx) => {
        const f = await fixture(tx);
        const { adult } = await one<{ adult: string }>(tx, sql`select (${f.today}::date - interval '18 years')::date::text as adult`);
        const birth = dob === "minor" ? addDays(f.today, -3650) : dob === "unknown" ? null : adult;
        const em = await ownAccountStudent(tx, f, birth);
        await setRequestContext(tx, ownerCtx());
        await tx.execute(sql`update student set message_recipient = 'student' where id = ${em.student}`);
        await setRequestContext(tx, anon());
        const r = await record(tx, em.account, em.student, addDays(f.today, 1), addDays(f.today, 1));
        expect(r.outcome).toBe("recorded");
        const w = await written(tx, em.student);
        if (dob === "18 today") {
          // An adult on the report's day (the birthday counts, as for portal eligibility): only the student.
          expect(r.message_ids).toHaveLength(1);
          expect(w.messages.map((m) => [m.recipient_kind, m.guardian_id])).toEqual([["student", null]]);
          return;
        }
        expect(r.message_ids).toHaveLength(3);
        // The student's own first, then the primary guardian, then the other.
        const byId = new Map(w.messages.map((m) => [m.id as string, m]));
        expect(r.message_ids.map((id) => [byId.get(id)!.recipient_kind, byId.get(id)!.guardian_id])).toEqual([
          ["student", null],
          ["guardian", f.guardianId],
          ["guardian", em.otherGuardian],
        ]);
        for (const m of w.messages) expect(m).toMatchObject({ related_id: r.absence_report_id, status: "queued", requested_by: null });
        await setRequestContext(tx, system());
        for (const id of r.message_ids) {
          expect(await facts(tx, id)).toMatchObject({ recipient_allowed: true, linked: true });
          expect(await guardians(tx, id)).toEqual([]);
        }
        // An unlinked parent no longer receives it.
        await setRequestContext(tx, ownerCtx());
        await tx.execute(sql`delete from student_guardian where student_id = ${em.student} and guardian_id = ${em.otherGuardian}`);
        await setRequestContext(tx, system());
        expect(await facts(tx, r.message_ids[2])).toMatchObject({ recipient_allowed: false, linked: false, phone: null });
      });
    }
  });

  it("a confirmation whose reporting account was disabled since falls back to the recipient choice", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 1));
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update student set message_recipient = 'student' where id = ${f.an}`);
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${f.guardianAccount}`);
      await setRequestContext(tx, system());
      expect(await facts(tx, r.message_ids[0])).toMatchObject({ recipient_allowed: false, phone: null });
    });
  });
});

describe("absent notices that are no longer due (#98)", () => {
  const cancelled = (tx: Tx, id: string) =>
    one<{ related_ok: boolean; cancelled: boolean | null }>(tx, sql`select related_ok, cancelled from app_message_render_values(${id})`);
  /** As the system actor: an absent notice request (student kind) about the session. */
  async function notice(tx: Tx, f: Fixture, sessionId: string, studentId = f.an): Promise<string> {
    const id = randomUUID();
    await setRequestContext(tx, system());
    await tx.execute(sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
                         values (${id}, ${A.id}, ${B1}, 'absent_notice', 'student', ${studentId}, 'class_session', ${sessionId})`);
    return id;
  }

  it("is due while the student is marked absent; present, late, excused or no mark cancel it; absent again keeps it", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const id = await notice(tx, f, f.sToday);
      const seen: Record<string, boolean | null> = {};
      seen.noMark = (await cancelled(tx, id)).cancelled;
      for (const status of ["absent", "present", "late", "excused", "absent"]) {
        await mark(tx, f, f.sToday, f.an, status);
        await setRequestContext(tx, system());
        seen[`${status}${status === "absent" && "absent" in seen ? "Again" : ""}`] = (await cancelled(tx, id)).cancelled;
      }
      expect(seen).toEqual({ noMark: true, absent: false, present: true, late: true, excused: true, absentAgain: false });
      // Another student's mark is not this one's.
      await mark(tx, f, f.sToday, f.cuong, "present");
      await setRequestContext(tx, system());
      expect((await cancelled(tx, id)).cancelled).toBe(false);
    });
  });

  it("a recorded absence report that covers the session cancels it (late report); one under review does not", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await mark(tx, f, f.sToday, f.an, "absent");
      const id = await notice(tx, f, f.sToday);
      expect((await cancelled(tx, id)).cancelled).toBe(false);
      await setRequestContext(tx, ownerCtx());
      const insert = (from: string, to: string, status: string, session: string | null = null) =>
        tx.execute(sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, class_session_id, reason, source, status)
                       values (${A.id}, ${B1}, ${f.an}, ${from}::date, ${to}::date, ${session}, ${status === "recorded" ? REASON : null}, 'staff', ${status})`);
      await insert(addDays(f.today, 1), addDays(f.today, 2), "recorded"); // other days
      await insert(f.today, f.today, "needs_review");
      await setRequestContext(tx, system());
      expect((await cancelled(tx, id)).cancelled).toBe(false);
      await setRequestContext(tx, ownerCtx());
      await insert(addDays(f.today, -2), addDays(f.today, 3), "recorded");
      await setRequestContext(tx, system());
      expect((await cancelled(tx, id)).cancelled).toBe(true);
    });
  });

  it("a one-session report cancels only its session's notice; other message types are never cancelled", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await mark(tx, f, f.s1, f.an, "absent");
      await mark(tx, f, f.s3, f.an, "absent");
      const n1 = await notice(tx, f, f.s1);
      const n3 = await notice(tx, f, f.s3);
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, class_session_id, reason, source, status)
                           values (${A.id}, ${B1}, ${f.an}, ${addDays(f.today, 1)}::date, ${addDays(f.today, 1)}::date, ${f.s1}, ${REASON}, 'staff', 'recorded')`);
      await setRequestContext(tx, system());
      expect([(await cancelled(tx, n1)).cancelled, (await cancelled(tx, n3)).cancelled]).toEqual([true, false]);
      // A make-up reminder about a session the student is not marked on goes out (schedule_change
      // is about a schedule_notice since 0133, #139).
      const sc = randomUUID();
      await tx.execute(sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
                           values (${sc}, ${A.id}, ${B1}, 'makeup_reminder', 'student', ${f.an}, 'class_session', ${f.s40})`);
      expect(await cancelled(tx, sc)).toEqual({ related_ok: true, cancelled: false });
      // related_ok false: cancelled is NULL like every value.
      const gone = await notice(tx, f, f.s1, f.binh);
      expect(await cancelled(tx, gone)).toEqual({ related_ok: false, cancelled: null });
    });
  });

  it("`cancelled` is final, charges nothing, and render values skip a cancelled message", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const id = await notice(tx, f, f.sToday);
      const other = await notice(tx, f, f.s1);
      expect(
        await codeOf(tx, sql`update message set status = 'cancelled', provider_message_id = 'p-1', cost_vnd = 0 where id = ${other}`),
      ).toBe("23514");
      // A retried row (an earlier failed attempt) can still be cancelled.
      await tx.execute(sql`update message set attempts = 1, last_error_code = 'send_failed', rendered_text = 'x' where id = ${id}`);
      await tx.execute(sql`update message set status = 'cancelled' where id = ${id}`);
      expect(await codeOf(tx, sql`update message set status = 'queued' where id = ${id}`)).toBe("23514");
      expect(await rows(tx, sql`select * from app_message_render_values(${id})`)).toEqual([]);
      expect(await rows(tx, sql`select * from app_message_family_guardians(${id})`)).toEqual([]);
      expect(MESSAGE_FINAL_STATUSES).toContain("cancelled");
    });
  });

  it("a teacher enqueues the absent notice of their own session as a student request (#98 AC1)", async () => {
    await inRolledBack(async (tx) => {
      // A seed session of the seed teacher with a roster student of its branch.
      const [p] = await rows<{ session: string; student: string; branch: string }>(
        tx,
        sql`select cs.id as session, ce.student_id as student, cs.branch_id as branch
              from class_session cs
              join teacher t on t.id in (cs.teacher_id, cs.substitute_teacher_id) and t.app_user_id = ${userOf("teacher").id}
              join tenant tn on tn.id = cs.tenant_id
              join class_enrolment ce on ce.class_id = cs.class_id
               and ce.joined_on <= (cs.starts_at at time zone tn.time_zone)::date
               and (ce.left_on is null or ce.left_on >= (cs.starts_at at time zone tn.time_zone)::date)
              join student s on s.id = ce.student_id and s.branch_id = cs.branch_id
             where not exists (select 1 from message m where m.related_id = cs.id)
             order by cs.starts_at, cs.id, ce.student_id limit 1`,
      );
      const [foreign] = await rows<{ session: string; student: string; branch: string }>(
        tx,
        sql`select cs.id as session, ce.student_id as student, cs.branch_id as branch
              from class_session cs join class_enrolment ce on ce.class_id = cs.class_id
              join student s on s.id = ce.student_id and s.branch_id = cs.branch_id
             where not exists (select 1 from teacher t where t.id in (cs.teacher_id, cs.substitute_teacher_id)
                                and t.app_user_id = ${userOf("teacher").id})
               and cs.branch_id in (select ub.branch_id from user_branch ub where ub.user_id = ${userOf("teacher").id})
             order by cs.starts_at, cs.id limit 1`,
      );
      const request = (x: { session: string; student: string; branch: string }) =>
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by)
            values (${A.id}, ${x.branch}, 'absent_notice', 'student', ${x.student}, 'class_session', ${x.session}, ${userOf("teacher").id})
            on conflict do nothing`;
      await setRequestContext(tx, staff("teacher"));
      expect(await codeOf(tx, request(p))).toBe("ok");
      expect(await codeOf(tx, request(p))).toBe("ok"); // saved twice: one row (idempotency key)
      if (foreign) expect(await codeOf(tx, request(foreign))).toBe("42501");
      await setRequestContext(tx, ownerCtx());
      const [{ n }] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from message where related_id = ${p.session} and student_id = ${p.student} and message_type = 'absent_notice'`,
      );
      expect(n).toBe(1);
    });
  });
});

describe("audit of a portal report", () => {
  it("the anonymous actor writes absence.recorded with the source and account, never the reason", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await record(tx, f.guardianAccount, f.an, addDays(f.today, 1), addDays(f.today, 1));
      // As src/lib/audit writes it (audit_log_insert is tenant-only, 0001; 0185 refuses `platform` only).
      await tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id, data)
                           values (${A.id}, 'anonymous', 'absence.recorded', 'absence_report', ${r.absence_report_id}, ${r.branch_id},
                                   ${JSON.stringify({ studentId: f.an, source: "portal", portalAccountId: f.guardianAccount })}::jsonb)`);
      await setRequestContext(tx, ownerCtx());
      const [row] = await rows<{ actor_type: string; data: Record<string, unknown> }>(
        tx,
        sql`select actor_type, data from audit_log where entity_id = ${r.absence_report_id}`,
      );
      expect(row.actor_type).toBe("anonymous");
      expect(JSON.stringify(row.data)).not.toContain(REASON);
    });
  });
});

describe("rollback of 0037", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0037_absence_portal_notice_cancel.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0037_absence_portal_notice_cancel.sql"), "utf8");
  // 0043 (#94) redefines app_message_obsolete and app_message_render_values: rolled back first
  // and re-applied last, as `pnpm db:rollback` would.
  const up43 = readFileSync(path.join(DIR, "0043_lesson_report_message.sql"), "utf8");
  const down43 = readFileSync(path.join(DIR, "down", "0043_lesson_report_message.sql"), "utf8");
  // 0045 (#230) redefines message_guard and the error-code CHECK: rolled back first, re-applied last.
  const up45 = readFileSync(path.join(DIR, "0045_message_queue_followups.sql"), "utf8");
  const down45 = readFileSync(path.join(DIR, "down", "0045_message_queue_followups.sql"), "utf8");
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace
                         and proname in ('app_portal_absence_sessions', 'app_portal_record_absence', 'app_absence_sessions',
                                         'app_message_obsolete', 'app_message_portal_reply')) as fns,
                      (select string_agg(tablename || '.' || policyname || ':' || array_to_string(roles, ',') || ':' ||
                                         coalesce(qual, '') || ':' || coalesce(with_check, ''), ' ' order by tablename, policyname)
                         from pg_policies where schemaname = 'public' and tablename in ('absence_report', 'message')) as pols,
                      (select string_agg(conname || ':' || pg_get_constraintdef(oid), ' ' order by conname)
                         from pg_constraint where conrelid = 'message'::regclass and contype = 'c') as checks,
                      (select string_agg(proname || ':' || md5(prosrc) || ':' || pg_get_function_result(oid), ' ' order by proname)
                         from pg_proc where pronamespace = 'public'::regnamespace
                          and proname in ('message_guard', 'app_message_render_values', 'app_message_recipient',
                                          'app_message_family_guardians')) as srcs,
                      (select has_function_privilege('iem_app', 'app_message_render_values(uuid)', 'EXECUTE')) as grant_ok`
    )[0] as { fns: number; pols: string; checks: string; srcs: string; grant_ok: boolean };

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: Awaited<ReturnType<typeof state>>[] = [];
    try {
      await owner.begin(async (tx) => {
        seen.push(await state(tx));
        // 0094 (#154) redefines app_message_render_values and app_message_obsolete again: rolled
        // back first and re-applied last.
        await dropAuditRowsOutside(tx, [DOWN_0096, DOWN_0094, down45, down43, downSql]);
        await tx.unsafe(ROLLBACK_0094);
        await tx.unsafe(down45);
        await tx.unsafe(down43);
        await tx.unsafe(downSql);
        seen.push(await state(tx));
        await tx.unsafe(upSql);
        await tx.unsafe(up43);
        await tx.unsafe(up45);
        await tx.unsafe(REAPPLY_0094);
        seen.push(await state(tx));
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(seen.map((s) => s.fns)).toEqual([5, 0, 5]);
    expect(seen[1].pols).toContain("message.message_insert:public:");
    expect(seen[1].pols).not.toContain("portal");
    expect(seen[1].pols).not.toContain("_owner_insert");
    expect(seen[1].checks).not.toContain("cancelled");
    expect(seen[1].srcs).not.toContain("cancelled boolean");
    expect(seen[1].grant_ok).toBe(true);
    expect(seen[0].srcs).toContain("cancelled boolean");
    expect(seen[2]).toEqual(seen[0]);
  });

  it("refuses while a message is cancelled, on the real rollback path (owner role, no app context)", async () => {
    const ctx = contextSettings(system());
    let message = "";
    try {
      await owner.begin(async (tx) => {
        for (const [k, v] of Object.entries(ctx)) await tx`select set_config(${k}, ${v}, true)`;
        await tx`update message set status = 'cancelled'
                  where id = (select id from message where status = 'queued' order by id limit 1)`;
        for (const k of Object.keys(ctx)) await tx`select set_config(${k}, '', true)`;
        await tx.unsafe(downSql);
        throw new Error("the rollback went through");
      });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/cannot roll back 0037_absence_portal_notice_cancel/);
    const [forced] = await owner<{ f: boolean }[]>`select relforcerowsecurity as f from pg_class where oid = 'message'::regclass`;
    expect(forced.f).toBe(true);
  });
});
