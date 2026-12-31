// Migration 0085_portal_attendance (issue #133): the portal's attendance history and make-up credits,
// and the make-up mark of the timetable, through app_portal_student_attendance /
// app_portal_student_makeup_credits / app_portal_student_sessions, called as the APP role in the
// anonymous context of a portal request. Covers: past sessions only, newest first, with the child's
// own status (unmarked = null), cancelled and moved sessions, roster dates, paused days left out,
// make-up sessions (also of a class the child is not in, without that class's report: 0031's rule),
// the class's report note but never the attendance note, keyset paging and limits; credits by status with valid-until and booked dates,
// effective expiry, cancelled credits hidden, never the exception reason; the timetable's is_makeup;
// another family's child, a student account and another center (no rows: the page answers 404);
// staff contexts refused (42501); the app role's anonymous context reads no credit directly;
// make-up and trial one-day places (0086, #76: that day's session, is_makeup for a make-up place,
// paused days left out, the class's report as 0031's lesson page); and the rollback chain. Fixtures are written as the seeded owner inside a rolled-back transaction.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0082, REAPPLY_0082, ROLLBACK_0082 } from "./rollback-0082";
import { DOWN_0085, REAPPLY_0085, ROLLBACK_0085 } from "./rollback-0085";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const ownerCtx = (t = A): UserContext => {
  const u = t.users.find((x) => x.role === "owner")!;
  return { tenantId: t.id, userId: u.id, role: "owner", branchIds: t.branches.map((b) => b.id) };
};
const anon = (t = A) => anonymousContext(t.id);
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const NOTE = "Ghi chú điểm danh nội bộ (mẫu)";
const REASON = "Lý do ngoại lệ riêng tư (mẫu)";
const REPORT_NOTE = "Cả lớp học tốt (mẫu)";
/** The report note of the other class's session An takes as a make-up: never shown to An's family. */
const OTHER_REPORT_NOTE = "Lớp khác học tốt (mẫu)";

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

let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0108${String(++phoneSeq).padStart(6, "0")}`;

type Fixture = {
  guardianAccount: string;
  studentAccount: string;
  /** Child of the guardian, on class 1 and class 2 since 2020-01-01. */
  an: string;
  /** Child of the guardian, on class 1 on 2020-01-02 only. */
  binh: string;
  /** Classmate of another family. */
  cuong: string;
  /** Adult student with their own account. */
  dung: string;
  /** Class 1 sessions by local day ("01".."11"), future "f1", "f2"; class 2 "c2"; other class "x-past", "x-future". */
  s: Record<string, string>;
  credits: { available: string; scheduled: string; used: string; expired: string; lapsed: string; cancelled: string };
};

let fixtureNo = 0;
async function fixture(tx: Tx): Promise<Fixture> {
  await setRequestContext(tx, ownerCtx());
  const tag = `PA-${++fixtureNo}-${randomUUID().slice(0, 6)}`;
  const mkClass = async (suffix: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
            values (${A.id}, ${B1}, ${COURSE.id}, ${`${tag}-${suffix}`}, ${`Lớp ${tag}-${suffix} (Mẫu)`}, '2020-01-01', 12, 'open')
            returning id`,
      )
    ).id;
  const class1 = await mkClass("1");
  const class2 = await mkClass("2");
  const other = await mkClass("3");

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
  const roster = new Map<string, { ce: string; enrolment: string }>();
  const join = async (cls: string, s: string, joined: string, left: string | null = null) => {
    const e = await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${s}, ${COURSE.id}, ${joined}::date) returning id`,
    );
    const ce = await one<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${B1}, ${cls}, ${e.id}, ${s}, ${joined}::date, ${left}::date) returning id`,
    );
    roster.set(`${cls}:${s}`, { ce: ce.id, enrolment: e.id });
  };
  const an = await student("Trần Văn An (Mẫu)");
  const binh = await student("Trần Thị Bình (Mẫu)");
  const cuong = await student("Đỗ Văn Cường Nhà Khác (Mẫu)");
  const dungPhone = newPhone();
  const dung = await student("Vũ Học Viên Dũng (Mẫu)", dungPhone);
  await join(class1, an, "2020-01-01");
  await join(class1, binh, "2020-01-02", "2020-01-02");
  await join(class1, cuong, "2020-01-01");
  await join(class1, dung, "2020-01-01");
  await join(class2, an, "2020-01-01");
  await join(other, cuong, "2020-01-01");

  const guardianPhone = newPhone();
  const guardian = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Điểm Danh (Mẫu)', ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
                         values (${A.id}, ${s}, ${guardian.id}, 'father')`);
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

  const s: Record<string, string> = {};
  let seq = 0;
  const session = async (key: string, cls: string, at: string, status = "scheduled") => {
    s[key] = (
      await one<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
            values (${A.id}, ${B1}, ${cls}, ${++seq}, ${at}::timestamptz, ${at}::timestamptz + interval '90 minutes', ${status})
            returning id`,
      )
    ).id;
  };
  // 03:00Z is 10:00 in Ho Chi Minh City: the local date equals the UTC date.
  for (const d of ["01", "02", "03", "04", "05", "08", "11"]) await session(d, class1, `2020-01-${d} 03:00Z`, "taught");
  await session("09", class1, "2020-01-09 03:00Z");
  await session("06", class1, "2020-01-06 03:00Z", "cancelled");
  await session("07", class1, "2020-01-07 03:00Z", "moved");
  await session("f1", class1, "2099-01-01 03:00Z");
  await session("f2", class1, "2099-01-02 03:00Z", "cancelled");
  await session("c2", class2, "2099-03-01 03:00Z");
  await session("x-past", other, "2020-01-12 03:00Z", "taught");
  await session("x-future", other, "2099-04-01 03:00Z");

  const attend = (day: string, st: string, status: string, cls = class1) =>
    tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
                   values (${A.id}, ${B1}, ${s[day]}, ${cls}, ${roster.get(`${cls}:${st}`)!.ce}, ${st}, ${status}, ${NOTE})`);
  await attend("01", an, "present");
  await attend("01", cuong, "late");
  await attend("02", an, "excused");
  await attend("03", an, "absent");
  await attend("04", an, "excused");
  await attend("05", an, "excused");
  await attend("08", an, "excused");
  await attend("11", an, "excused");
  await tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, coverage, topic, teacher_note)
                       values (${A.id}, ${B1}, ${s["01"]}, ${class1}, 'full', 'Bài 1 (mẫu)', ${REPORT_NOTE})`);
  // A report in the other class (An's make-up session only, not on its roster): 0031's rule hides it.
  await tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, coverage, topic, teacher_note)
                       values (${A.id}, ${B1}, ${s["x-past"]}, ${other}, 'full', 'Bài 12 (mẫu)', ${OTHER_REPORT_NOTE})`);
  // 2020-01-09 is a paused day of An's class 1 place: not expected, not listed.
  await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
                       values (${A.id}, ${B1}, ${roster.get(`${class1}:${an}`)!.enrolment}, '2020-01-09', '2020-01-09', 'Gia đình đi xa (mẫu)')`);

  const enrolment = roster.get(`${class1}:${an}`)!.enrolment;
  const credit = async (day: string, kind: "excused" | "exception", expires: string | null) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, expires_at)
            values (${A.id}, ${B1}, ${enrolment}, ${an}, ${s[day]}, ${kind}, ${kind === "exception" ? REASON : null}, ${expires}::timestamptz)
            returning id`,
      )
    ).id;
  const available = await credit("02", "excused", "2099-06-01 00:00+07");
  const scheduled = await credit("03", "exception", null);
  await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${s["x-future"]} where id = ${scheduled}`);
  const expired = await credit("04", "excused", "2020-02-04 00:00+07");
  await tx.execute(sql`update makeup_credit set status = 'expired' where id = ${expired}`);
  // Past its expiry but not yet marked by the daily job: shown as expired.
  const lapsed = await credit("05", "excused", "2020-02-05 00:00+07");
  const cancelled = await credit("08", "excused", "2099-06-01 00:00+07");
  const used = await credit("11", "excused", "2099-06-01 00:00+07");
  await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${s["x-past"]} where id = ${used}`);
  await tx.execute(sql`update makeup_credit set status = 'used' where id = ${used}`);
  // The teacher's correction: the available credit of 2020-01-08 is cancelled by the database.
  await tx.execute(sql`update attendance set status = 'present' where tenant_id = ${A.id} and class_session_id = ${s["08"]} and student_id = ${an}`);

  await setRequestContext(tx, anon());
  return {
    guardianAccount: ga.id,
    studentAccount: sa.id,
    an,
    binh,
    cuong,
    dung,
    s,
    credits: { available, scheduled, used, expired, lapsed, cancelled },
  };
}

type AttendanceRow = {
  class_session_id: string;
  class_code: string;
  class_name: string;
  starts_at: string;
  session_day: string;
  session_status: string;
  attendance_status: string | null;
  is_makeup: boolean;
  has_report: boolean;
  teacher_note: string | null;
  ai_assisted: boolean;
};
const history = (tx: Tx, account: string, student: string, limit = 50, before: [string, string | null] | null = null) =>
  rows<AttendanceRow>(
    tx,
    sql`select class_session_id, class_code, class_name, starts_at::text, session_day::text, session_status,
               attendance_status, is_makeup, has_report, teacher_note, ai_assisted
          from app_portal_student_attendance(${account}, ${student}, ${before?.[0] ?? null}::timestamptz,
                                             ${before?.[1] ?? null}::uuid, ${limit})`,
  );
type CreditRow = {
  credit_id: string;
  kind: string;
  status: string;
  course_name: string;
  missed_class_session_id: string;
  missed_on: string;
  valid_until: string | null;
  scheduled_class_session_id: string | null;
  scheduled_on: string | null;
  scheduled_branch_name: string | null;
};
const credits = (tx: Tx, account: string, student: string) =>
  rows<CreditRow & Record<string, unknown>>(
    tx,
    sql`select *, missed_on::text as missed_on, valid_until::text as valid_until, scheduled_on::text as scheduled_on
          from app_portal_student_makeup_credits(${account}, ${student})`,
  );
type SessionRow = { class_session_id: string; status: string; is_makeup: boolean };
const timetable = (tx: Tx, account: string, student: string, limit = 50) =>
  rows<SessionRow>(
    tx,
    sql`select class_session_id, status, is_makeup from app_portal_student_sessions(${account}, ${student}, ${limit})`,
  );

describe("app_portal_student_attendance (#133 AC1, AC3)", () => {
  it("lists the sessions that have started, newest first, with the child's status; never the attendance note", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await history(tx, f.guardianAccount, f.an);
      expect(r.map((x) => [x.session_day, x.session_status, x.attendance_status, x.is_makeup, x.has_report])).toEqual([
        // A make-up taken in a class An is not on the roster of.
        ["2020-01-12", "taught", null, true, false],
        ["2020-01-11", "taught", "excused", false, false],
        // 2020-01-09 is paused: left out.
        ["2020-01-08", "taught", "present", false, false],
        ["2020-01-07", "moved", null, false, false],
        ["2020-01-06", "cancelled", null, false, false],
        ["2020-01-05", "taught", "excused", false, false],
        ["2020-01-04", "taught", "excused", false, false],
        ["2020-01-03", "taught", "absent", false, false],
        ["2020-01-02", "taught", "excused", false, false],
        ["2020-01-01", "taught", "present", false, true],
      ]);
      expect(r.at(-1)!.teacher_note).toBe(REPORT_NOTE);
      expect(r.slice(0, -1).every((x) => x.teacher_note === null)).toBe(true);
      expect(r[0].class_session_id).toBe(f.s["x-past"]);
      expect(r[1].class_code).toMatch(/^PA-/);
      const text = JSON.stringify(r);
      expect(text).not.toContain(NOTE);
      expect(text).not.toContain(f.s.f1);
      // Binh: on the roster of 2020-01-02 only, not marked.
      const binh = await history(tx, f.guardianAccount, f.binh);
      expect(binh.map((x) => [x.session_day, x.attendance_status])).toEqual([["2020-01-02", null]]);
    });
  });

  it("says that AI helped with a note only where the note itself is shown (#699)", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const marks = async () => (await history(tx, f.guardianAccount, f.an)).filter((x) => x.ai_assisted).map((x) => x.class_session_id);
      expect(await marks()).toEqual([]);
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update lesson_report set ai_assisted = true where class_session_id in (${f.s["01"]}, ${f.s["x-past"]})`);
      await setRequestContext(tx, anon());
      // x-past: a make-up in a class the child is not on, whose note is hidden; so is its mark.
      expect(await marks()).toEqual([f.s["01"]]);
    });
  });

  it("a make-up session in a class the child is not on: no report note and has_report false (0031's rule)", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await history(tx, f.guardianAccount, f.an);
      const makeup = r.find((x) => x.class_session_id === f.s["x-past"])!;
      expect(makeup).toMatchObject({ is_makeup: true, has_report: false, teacher_note: null });
      expect(JSON.stringify(r)).not.toContain(OTHER_REPORT_NOTE);
      // The lesson page refuses the same session (0031): the history offers no link to it.
      const lesson = await rows(tx, sql`select * from app_portal_student_lesson(${f.guardianAccount}, ${f.an}, ${f.s["x-past"]})`);
      expect(lesson).toEqual([]);
    });
  });

  it("pages by (starts_at, id); limits 1-50", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const all = await history(tx, f.guardianAccount, f.an);
      const seen: string[] = [];
      let before: [string, string] | null = null;
      for (let i = 0; i < 5; i++) {
        const page = await history(tx, f.guardianAccount, f.an, 4, before);
        if (page.length === 0) break;
        seen.push(...page.map((x) => x.class_session_id));
        before = [page.at(-1)!.starts_at, page.at(-1)!.class_session_id];
      }
      expect(seen).toEqual(all.map((x) => x.class_session_id));
      const earlier = await history(tx, f.guardianAccount, f.an, 50, [all[1].starts_at, null]);
      expect(earlier[0].class_session_id).toBe(all[2].class_session_id);
      expect(await history(tx, f.guardianAccount, f.an, 0)).toEqual([]);
      expect(await codeOf(tx, sql`select * from app_portal_student_attendance(${f.guardianAccount}, ${f.an}, null, null, 51)`)).toBe("54000");
    });
  });
});

describe("app_portal_student_makeup_credits (#133 AC2)", () => {
  it("lists scheduled, available, used and expired credits with dates; hides cancelled ones and the exception reason", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await credits(tx, f.guardianAccount, f.an);
      expect(r.map((x) => [x.credit_id, x.kind, x.status, x.missed_on, x.valid_until, x.scheduled_class_session_id, x.scheduled_on])).toEqual([
        [f.credits.scheduled, "exception", "scheduled", "2020-01-03", null, f.s["x-future"], "2099-04-01"],
        [f.credits.available, "excused", "available", "2020-01-02", "2099-05-31", null, null],
        [f.credits.used, "excused", "used", "2020-01-11", "2099-05-31", f.s["x-past"], "2020-01-12"],
        [f.credits.lapsed, "excused", "expired", "2020-01-05", "2020-02-04", null, null],
        [f.credits.expired, "excused", "expired", "2020-01-04", "2020-02-03", null, null],
      ]);
      expect(r[0].course_name).toBe(COURSE.name);
      expect(r[0].scheduled_branch_name).toBeTruthy();
      const text = JSON.stringify(r);
      expect(text).not.toContain(REASON);
      expect(text).not.toContain(f.credits.cancelled);
      expect(Object.keys(r[0])).not.toContain("exception_reason");
      expect(await credits(tx, f.guardianAccount, f.binh)).toEqual([]);
    });
  });
});

describe("app_portal_student_sessions marks make-up sessions (#133 AC3)", () => {
  it("adds the booked make-up session with is_makeup; keeps cancelled sessions with their status", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await timetable(tx, f.guardianAccount, f.an);
      expect(r.map((x) => [x.class_session_id, x.status, x.is_makeup])).toEqual([
        [f.s.f1, "scheduled", false],
        [f.s.f2, "cancelled", false],
        [f.s.c2, "scheduled", false],
        [f.s["x-future"], "scheduled", true],
      ]);
    });
  });
});

describe("make-up and trial places in the portal (0086, #76; defaults row 209)", () => {
  const MAKEUP_NOTE = "Buổi học bù: cả lớp học tốt (mẫu)";
  const TRIAL_NOTE = "Buổi học thử: cả lớp học tốt (mẫu)";
  /**
   * On top of the fixture: An has one-day make-up places in the other class on 2020-01-13,
   * 2020-01-16 (a paused day of An's enrolment) and 2099-05-01, no credit points at any; Binh has
   * one-day trial places there on 2020-01-14 and 2099-05-02. The other class also meets on
   * 2020-01-15 and 2099-05-03 (neither child has a place those days). Reports with notes on the
   * 13th and 14th.
   */
  const places = async (tx: Tx, f: Fixture) => {
    await setRequestContext(tx, ownerCtx());
    const other = (await one<{ id: string }>(tx, sql`select class_id as id from class_session where id = ${f.s["x-past"]}`)).id;
    const anEnrolment = (
      await one<{ id: string }>(
        tx,
        sql`select ce.enrolment_id as id from class_enrolment ce join class_session s on s.class_id = ce.class_id
             where s.id = ${f.s["01"]} and ce.student_id = ${f.an}`,
      )
    ).id;
    let seq = 100;
    const session = async (at: string) =>
      (
        await one<{ id: string }>(
          tx,
          sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
              values (${A.id}, ${B1}, ${other}, ${++seq}, ${at}::timestamptz, ${at}::timestamptz + interval '90 minutes',
                      ${at.startsWith("2020") ? "taught" : "scheduled"}) returning id`,
        )
      ).id;
    const mk = { past: await session("2020-01-13 03:00Z"), future: await session("2099-05-01 03:00Z") };
    const tr = { past: await session("2020-01-14 03:00Z"), future: await session("2099-05-02 03:00Z") };
    const later = { past: await session("2020-01-15 03:00Z"), future: await session("2099-05-03 03:00Z") };
    const paused = await session("2020-01-16 03:00Z");
    const place = async (student: string, enrolment: string | null, day: string, tag: "makeup" | "trial") =>
      (
        await one<{ id: string }>(
          tx,
          sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
              values (${A.id}, ${B1}, ${other}, ${enrolment}, ${student}, ${day}::date, ${day}::date, ${tag}) returning id`,
        )
      ).id;
    const mkPlace = await place(f.an, anEnrolment, "2020-01-13", "makeup");
    await place(f.an, anEnrolment, "2099-05-01", "makeup");
    await place(f.an, anEnrolment, "2020-01-16", "makeup");
    const trPlace = await place(f.binh, null, "2020-01-14", "trial");
    await place(f.binh, null, "2099-05-02", "trial");
    await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
                         values (${A.id}, ${B1}, ${anEnrolment}, '2020-01-16', '2020-01-16', 'Gia đình đi xa (mẫu)')`);
    await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
                         values (${A.id}, ${B1}, ${mk.past}, ${other}, ${mkPlace}, ${f.an}, 'present', ${NOTE}),
                                (${A.id}, ${B1}, ${tr.past}, ${other}, ${trPlace}, ${f.binh}, 'late', ${NOTE})`);
    await tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, coverage, topic, teacher_note)
                         values (${A.id}, ${B1}, ${mk.past}, ${other}, 'full', 'Bài 13 (mẫu)', ${MAKEUP_NOTE}),
                                (${A.id}, ${B1}, ${tr.past}, ${other}, 'full', 'Bài 14 (mẫu)', ${TRIAL_NOTE})`);
    await setRequestContext(tx, anon());
    return { mk, tr, later, paused };
  };

  it("history: a make-up place shows that day's session as a make-up with the class's report; not on a paused day; nothing else of that class", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const p = await places(tx, f);
      const r = await history(tx, f.guardianAccount, f.an);
      expect(r[0]).toMatchObject({
        class_session_id: p.mk.past,
        session_day: "2020-01-13",
        attendance_status: "present",
        is_makeup: true,
        has_report: true,
        teacher_note: MAKEUP_NOTE,
      });
      // The credit-booked make-up of 2020-01-12 is unchanged (no place: no report), and the
      // other class's later session (no place that day) is not listed.
      expect(r[1]).toMatchObject({ class_session_id: f.s["x-past"], is_makeup: true, has_report: false, teacher_note: null });
      expect(r.map((x) => x.class_session_id)).not.toContain(p.later.past);
      // A paused day of the enrolment: not expected, as for the child's own class (the attendance
      // guard refuses a mark there too).
      expect(r.map((x) => x.class_session_id)).not.toContain(p.paused);
      expect(r).toHaveLength(11);
      expect(JSON.stringify(r)).not.toContain(NOTE);
      // has_report true means the lesson page answers for the same session (0031's rule).
      const lesson = await rows(tx, sql`select * from app_portal_student_lesson(${f.guardianAccount}, ${f.an}, ${p.mk.past})`);
      expect(lesson).toHaveLength(1);
    });
  });

  it("history: a trial place shows that day's session as an ordinary lesson (no make-up mark), its mark and the class's report", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const p = await places(tx, f);
      const r = await history(tx, f.guardianAccount, f.binh);
      expect(r.map((x) => [x.class_session_id, x.session_day, x.attendance_status, x.is_makeup, x.has_report, x.teacher_note])).toEqual([
        [p.tr.past, "2020-01-14", "late", false, true, TRIAL_NOTE],
        [f.s["02"], "2020-01-02", null, false, false, null],
      ]);
      // Neither child's place leaks to the other or to another family.
      expect((await history(tx, f.guardianAccount, f.an)).map((x) => x.class_session_id)).not.toContain(p.tr.past);
      expect(await history(tx, f.studentAccount, f.binh)).toEqual([]);
    });
  });

  it("timetable: the make-up place's session is marked is_makeup, the trial's is listed unmarked; other days of that class are not listed", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const p = await places(tx, f);
      const an = await timetable(tx, f.guardianAccount, f.an);
      expect(an.map((x) => [x.class_session_id, x.is_makeup])).toEqual([
        [f.s.f1, false],
        [f.s.f2, false],
        [f.s.c2, false],
        [f.s["x-future"], true],
        [p.mk.future, true],
      ]);
      const binh = await timetable(tx, f.guardianAccount, f.binh);
      expect(binh.map((x) => [x.class_session_id, x.is_makeup])).toEqual([[p.tr.future, false]]);
      expect(JSON.stringify([an, binh])).not.toContain(p.later.future);
    });
  });
});

describe("portal attendance functions: who may call them (#133 AC4)", () => {
  it("another family's child, another account's student and another center get no rows", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      for (const [account, student] of [
        [f.guardianAccount, f.cuong],
        [f.guardianAccount, f.dung],
        [f.studentAccount, f.an],
        [f.guardianAccount, randomUUID()],
      ]) {
        expect(await history(tx, account, student)).toEqual([]);
        expect(await credits(tx, account, student)).toEqual([]);
        expect(await timetable(tx, account, student)).toEqual([]);
      }
      // The student account sees itself.
      expect((await history(tx, f.studentAccount, f.dung)).length).toBeGreaterThan(0);
      // Another center's anonymous context with this center's account.
      await setRequestContext(tx, anon(B));
      expect(await history(tx, f.guardianAccount, f.an)).toEqual([]);
      expect(await credits(tx, f.guardianAccount, f.an)).toEqual([]);
      expect(await timetable(tx, f.guardianAccount, f.an)).toEqual([]);
    });
  });

  it("staff contexts get 42501; the app role's anonymous context reads no credit row", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from makeup_credit`);
      expect(n.n).toBe(0);
      await setRequestContext(tx, ownerCtx());
      for (const q of [
        sql`select * from app_portal_student_attendance(${f.guardianAccount}, ${f.an}, null, null, 10)`,
        sql`select * from app_portal_student_makeup_credits(${f.guardianAccount}, ${f.an})`,
        sql`select * from app_portal_student_sessions(${f.guardianAccount}, ${f.an}, 10)`,
      ]) {
        expect(await codeOf(tx, q)).toBe("42501");
      }
    });
  });
});

describe("rollback of 0085", () => {
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select count(*)::int from pg_proc where pronamespace = 'public'::regnamespace
                         and proname in ('app_portal_student_attendance', 'app_portal_student_makeup_credits')) as fns,
                      (select md5(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '')) from pg_proc p
                        where p.pronamespace = 'public'::regnamespace and p.proname = 'app_portal_student_sessions') as sessions,
                      (select pg_get_function_result(p.oid) from pg_proc p
                        where p.pronamespace = 'public'::regnamespace and p.proname = 'app_portal_student_sessions') as result,
                      (select string_agg(policyname || ':' || array_to_string(roles, ',') || ':' || coalesce(qual, ''), ' ' order by policyname)
                         from pg_policies where schemaname = 'public' and tablename = 'makeup_credit' and cmd = 'SELECT') as pols`
    )[0] as { fns: number; sessions: string; result: string; pols: string };

  it("down drops the new functions and policy and restores 0054's timetable and 0063's policy; up and the 0082 chain restore 0085", async () => {
    const seen: Record<string, Awaited<ReturnType<typeof state>>> = {};
    try {
      await owner.begin(async (tx) => {
        seen.before = await state(tx);
        await tx.unsafe(ROLLBACK_0085);
        seen.down = await state(tx);
        await tx.unsafe(REAPPLY_0085); // 0085, then 0086 (#76) and 0087 (#116), which ROLLBACK_0085 rolled back first
        seen.up = await state(tx);
        await dropAuditRowsOutside(tx, [DOWN_0085, DOWN_0082]);
        await tx.unsafe(ROLLBACK_0082);
        seen.at0079 = await state(tx);
        await tx.unsafe(REAPPLY_0082);
        seen.again = await state(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(seen.before.fns).toBe(2);
    expect(seen.before.result).toContain("is_makeup boolean");
    expect(seen.before.pols).toContain("makeup_credit_portal_read:iem_owner");
    expect(seen.before.pols).toContain("'anonymous'");
    expect(seen.down.fns).toBe(0);
    expect(seen.down.result).not.toContain("is_makeup");
    expect(seen.down.pols).not.toContain("portal_read");
    expect(seen.down.pols).not.toContain("anonymous");
    expect(seen.at0079).toEqual(seen.down);
    expect(seen.up).toEqual(seen.before);
    expect(seen.again).toEqual(seen.before);
  });
});
