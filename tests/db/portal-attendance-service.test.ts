// Portal attendance service (issue #133, src/features/portal-attendance/service.ts) against the
// real database: the page's child selection (another family's child and an unknown id are
// not_found), a student account sees itself only, paging by 20 with the credits on the first page
// only, and the attendance note and the credit's exception reason never appear in the view. Runs
// as the APP role in the anonymous context of a portal request, as the page does. Every fixture
// is written as the seed owner inside a rolled-back transaction.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { ATTENDANCE_PAGE, cursorParam, loadPortalAttendance, parseCursor } from "@/features/portal-attendance/service";
import { portalStudentSessions } from "@/features/portal-timetable/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const ownerCtx = (): UserContext => {
  const u = A.users.find((x) => x.role === "owner")!;
  return { tenantId: A.id, userId: u.id, role: "owner", branchIds: A.branches.map((b) => b.id) };
};
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const NOTE = "Ghi chú điểm danh nội bộ (mẫu)";
const REASON = "Lý do ngoại lệ riêng tư (mẫu)";
const REPORT_NOTE = "Cả lớp học tốt (mẫu)";
const SESSIONS = 25;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

type Q = ReturnType<typeof sql>;
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return ((await tx.execute(q)) as unknown as T[])[0];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await withTenant(
      ownerCtx() as RequestContext,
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
let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0109${String(++phoneSeq).padStart(6, "0")}`;

async function fixture(tx: Tx) {
  await setRequestContext(tx, ownerCtx());
  const tag = `PAS-${randomUUID().slice(0, 6)}`;
  const cls = (
    await one<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
          values (${A.id}, ${B1}, ${COURSE.id}, ${tag}, ${`Lớp ${tag} (Mẫu)`}, '2020-01-01', 12, 'open') returning id`,
    )
  ).id;
  const student = async (name: string, phone?: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
            values (${A.id}, ${B1}, ${`PAS-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name},
                    ${phone ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`}, ${phone ?? null}, ${!!phone})
            returning id`,
      )
    ).id;
  const ce = new Map<string, { ce: string; enrolment: string }>();
  const join = async (s: string) => {
    const e = await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${s}, ${COURSE.id}, '2020-01-01') returning id`,
    );
    const c = await one<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${A.id}, ${B1}, ${cls}, ${e.id}, ${s}, '2020-01-01') returning id`,
    );
    ce.set(s, { ce: c.id, enrolment: e.id });
  };
  const an = await student("Trần Văn An (Mẫu)");
  const binh = await student("Trần Thị Bình (Mẫu)");
  const cuong = await student("Đỗ Văn Cường Nhà Khác (Mẫu)");
  const dungPhone = newPhone();
  const dung = await student("Vũ Học Viên Dũng (Mẫu)", dungPhone);
  for (const s of [an, binh, cuong, dung]) await join(s);

  const guardianPhone = newPhone();
  const g = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Điểm Danh (Mẫu)', ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${g.id}, 'father')`);
  }
  const ga = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${ga.id}, ${s})`);
  }
  const sa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${dung}, ${dungPhone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${sa.id}, ${dung})`);

  // 03:00Z is 10:00 in Ho Chi Minh City. Sessions 2020-02-01 .. 2020-02-25, all taught.
  const ids: string[] = [];
  for (let i = 1; i <= SESSIONS; i++) {
    const day = `2020-02-${String(i).padStart(2, "0")}`;
    ids.push(
      (
        await one<{ id: string }>(
          tx,
          sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
              values (${A.id}, ${B1}, ${cls}, ${i}, ${`${day} 03:00Z`}::timestamptz, ${`${day} 03:00Z`}::timestamptz + interval '90 minutes', 'taught')
              returning id`,
        )
      ).id,
    );
  }
  const future = (
    await one<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
          values (${A.id}, ${B1}, ${cls}, 99, '2099-01-01 03:00Z', '2099-01-01 04:30Z', 'scheduled') returning id`,
    )
  ).id;
  // The newest session: An absent with a staff note (an exception credit needs an absent mark); a lesson report with a note to the class.
  await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
                       values (${A.id}, ${B1}, ${ids[SESSIONS - 1]}, ${cls}, ${ce.get(an)!.ce}, ${an}, 'absent', ${NOTE})`);
  await tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, coverage, topic, teacher_note)
                       values (${A.id}, ${B1}, ${ids[SESSIONS - 1]}, ${cls}, 'full', 'Bài mẫu', ${REPORT_NOTE})`);
  // An excused credit, booked into the future session: a make-up on the timetable.
  const credit = await one<{ id: string }>(
    tx,
    sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason)
        values (${A.id}, ${B1}, ${ce.get(an)!.enrolment}, ${an}, ${ids[SESSIONS - 1]}, 'exception', ${REASON}) returning id`,
  );
  await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${future} where id = ${credit.id}`);
  await setRequestContext(tx, anonymousContext(A.id));
  return { ga: ga.id, sa: sa.id, an, binh, cuong, dung, last: ids[SESSIONS - 1], future };
}

const guardian = (f: { ga: string }) => ({ portalAccountId: f.ga, kind: "guardian" as const });

describe("loadPortalAttendance (#133)", () => {
  it("lists a child's sessions with status, the class report note and the lesson link; first page carries the credits", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await loadPortalAttendance(tx, guardian(f), f.an);
      if (r.status !== "ok") throw new Error("not ok");
      expect(r.showSwitcher).toBe(true);
      expect(r.child?.studentId).toBe(f.an);
      expect(r.items).toHaveLength(ATTENDANCE_PAGE);
      expect(r.items[0]).toMatchObject({
        sessionId: f.last,
        date: "2020-02-25",
        time: "10:00–11:30",
        sessionStatus: "taught",
        attendance: "absent",
        makeup: false,
        teacherNote: REPORT_NOTE,
        lessonHref: `/portal/learning/${f.last}?child=${f.an}`,
      });
      expect(r.items[1]).toMatchObject({ attendance: null, lessonHref: null, teacherNote: null });
      expect(r.credits).toHaveLength(1);
      expect(r.credits![0]).toMatchObject({ status: "scheduled", validUntil: null, scheduled: { date: "2099-01-01", time: "10:00–11:30" } });
      const dump = JSON.stringify(r);
      expect(dump).not.toContain(NOTE);
      expect(dump).not.toContain(REASON);
    });
  });

  it("pages by 20 with ?before=, the credits on the first page only", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const first = await loadPortalAttendance(tx, guardian(f), f.an);
      if (first.status !== "ok" || !first.next) throw new Error("expected a next page");
      expect(first.credits).not.toBeNull();
      const cursor = parseCursor(cursorParam(first.next));
      expect(cursor).toEqual(first.next);
      const second = await loadPortalAttendance(tx, guardian(f), f.an, cursor);
      if (second.status !== "ok") throw new Error("not ok");
      expect(second.items).toHaveLength(SESSIONS - ATTENDANCE_PAGE);
      expect(second.next).toBeNull();
      expect(second.credits).toBeNull();
      const ids = new Set([...first.items, ...second.items].map((i) => i.sessionId));
      expect(ids.size).toBe(SESSIONS);
    });
  });

  it("another family's child, an unknown id and a malformed id are not_found; no child selected = the first", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      for (const requested of [f.cuong, f.dung, randomUUID(), "not-an-id"]) {
        expect(await loadPortalAttendance(tx, guardian(f), requested)).toEqual({ status: "not_found" });
      }
      const none = await loadPortalAttendance(tx, guardian(f), undefined);
      expect(none.status === "ok" && none.child?.studentId).toBeTruthy();
      const other = await loadPortalAttendance(tx, guardian(f), f.binh);
      expect(other.status === "ok" && other.child?.studentId).toBe(f.binh);
    });
  });

  it("a student account sees itself only, with no switcher", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const account = { portalAccountId: f.sa, kind: "student" as const };
      const r = await loadPortalAttendance(tx, account, undefined);
      if (r.status !== "ok") throw new Error("not ok");
      expect(r.showSwitcher).toBe(false);
      expect(r.child?.studentId).toBe(f.dung);
      expect(r.items).toHaveLength(ATTENDANCE_PAGE);
      expect(r.credits).toEqual([]);
      expect(await loadPortalAttendance(tx, account, f.an)).toEqual({ status: "not_found" });
    });
  });
});

describe("portalStudentSessions marks (#133 AC3)", () => {
  it("returns the booked make-up session as a make-up", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const views = await portalStudentSessions(tx, f.ga, f.an, "Asia/Ho_Chi_Minh", 50);
      const makeup = views.find((v) => v.id === f.future);
      expect(makeup).toMatchObject({ makeup: true, moved: false });
      const none = await portalStudentSessions(tx, f.ga, f.binh, "Asia/Ho_Chi_Minh", 50);
      expect(none.some((v) => v.makeup)).toBe(false);
    });
  });
});
