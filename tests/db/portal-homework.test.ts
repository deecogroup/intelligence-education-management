// Migration 0146_portal_homework_due (issue #377 item 1): app_portal_student_homework, the portal
// home's list of a child's homework due in a date range, called as the APP role in the anonymous
// context of a portal request. Covers: a guardian sees their child's homework in the range (and an
// exercise of an older lesson due later, which the old six-lessons lookup missed), the range edges,
// NULL / reversed / too long ranges, another family's child in the same class, a student account
// sees only itself, the homework reminders' rule (trial place none, a place that ended before the
// due date none, cancelled lesson none), staff and system contexts refused (42501), another tenant
// empty, every session id opens the lesson page, and the rollback. Fixtures are written as the
// seed owner inside rolled-back transactions.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { todayIn } from "@/lib/format/date";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0144, REAPPLY_0144, ROLLBACK_0144, UP_0144 } from "./rollback-0144";
import { DOWN_0146, REAPPLY_0146, ROLLBACK_0146, UP_0146 } from "./rollback-0146";
import { REAPPLY_0147, ROLLBACK_0147 } from "./rollback-0147";
import { dropAuditRowsOutside } from "./audit-rollback";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const ownerCtx = (t = A): UserContext => {
  const u = t.users.find((x) => x.role === "owner")!;
  return { tenantId: t.id, userId: u.id, role: "owner", branchIds: t.branches.map((b) => b.id) };
};
const anon = (t = A) => anonymousContext(t.id);
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: Q) => (await rows<T>(tx, q))[0];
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
  /** Guardian's child, regular place since day -30. */
  an: string;
  /** Guardian's child, trial place on the day of session 7 only. */
  binh: string;
  /** Guardian's child, regular place that ended on day +2. */
  chi: string;
  /** Classmate of another family, no account here. */
  cuong: string;
  /** Adult student with their own account, regular place. */
  dung: string;
  className: string;
  /** Taught sessions, oldest first: day -8 ... day -1 (index 0 = day -8). */
  sessions: string[];
  cancelled: string;
};

async function fixture(tx: Tx): Promise<Fixture> {
  await setRequestContext(tx, ownerCtx());
  const tag = `PH-${randomUUID().slice(0, 6)}`;
  const className = `Lớp ${tag} (Mẫu)`;
  const classId = (
    await one<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
          values (${A.id}, ${B1}, ${COURSE.id}, ${tag}, ${className}, ${day(-30)}::date, 12, 'open') returning id`,
    )
  ).id;
  const student = async (name: string, adultPhone?: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
            values (${A.id}, ${B1}, ${`PH-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name},
                    ${adultPhone ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`},
                    ${adultPhone ?? null}, ${adultPhone ? true : false}) returning id`,
      )
    ).id;
  const join = async (s: string, joined: string, left: string | null, tagName: "regular" | "trial" = "regular") => {
    const e =
      tagName === "regular"
        ? (
            await one<{ id: string }>(
              tx,
              sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
                  values (${A.id}, ${B1}, ${s}, ${COURSE.id}, ${joined}::date) returning id`,
            )
          ).id
        : null;
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
                         values (${A.id}, ${B1}, ${classId}, ${e}, ${s}, ${joined}::date, ${left}::date, ${tagName})`);
  };
  const an = await student("Nguyễn Văn An Bài Nhà (Mẫu)");
  const binh = await student("Nguyễn Thị Bình Học Thử (Mẫu)");
  const chi = await student("Nguyễn Thị Chi Nghỉ Lớp (Mẫu)");
  const cuong = await student("Lê Văn Cường Nhà Khác (Mẫu)");
  const dungPhone = newPhone();
  const dung = await student("Phạm Học Viên Dũng (Mẫu)", dungPhone);
  await join(an, day(-30), null);
  await join(binh, day(-1), day(-1), "trial");
  await join(chi, day(-30), day(2));
  await join(cuong, day(-30), null);
  await join(dung, day(-30), null);

  const guardianPhone = newPhone();
  const guardian = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Bài Nhà (Mẫu)', ${guardianPhone}) returning id`,
  );
  const ga = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${guardian.id}, ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh, chi]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${guardian.id}, 'mother')`);
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${ga.id}, ${s})`);
  }
  const sa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${dung}, ${dungPhone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${sa.id}, ${dung})`);

  // 10:00 local (UTC+7, 15:00 for the cancelled one) on each day: the local date is the day itself.
  const session = async (seq: number, d: string, status: string, hour = "10") =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
            values (${A.id}, ${B1}, ${classId}, ${seq}, ${`${d}T${hour}:00:00+07:00`}::timestamptz,
                    ${`${d}T${hour}:30:00+07:00`}::timestamptz, ${status}) returning id`,
      )
    ).id;
  const report = async (sessionId: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic)
            values (${A.id}, ${B1}, ${sessionId}, ${classId}, 'Chủ đề (mẫu)') returning id`,
      )
    ).id;
  const exercise = async (sessionId: string, reportId: string, title: string, due: string, sort = 1) =>
    tx.execute(sql`insert into exercise (tenant_id, branch_id, class_session_id, lesson_report_id, title, sort_order, due_date)
                   values (${A.id}, ${B1}, ${sessionId}, ${reportId}, ${title}, ${sort}, ${due}::date)`);

  // Eight taught lessons with reports (day -8 ... day -1), each with homework; the oldest one's
  // exercise is due later than the newest ones' (the six-newest-lessons lookup missed it).
  const sessions: string[] = [];
  const reports: string[] = [];
  for (let i = 0; i < 8; i++) {
    sessions.push(await session(i + 1, day(i - 8), "taught"));
    reports.push(await report(sessions[i]));
  }
  await exercise(sessions[0], reports[0], "Bài cũ nộp muộn (mẫu)", day(5));
  await exercise(sessions[1], reports[1], "Bài đã quá hạn (mẫu)", day(-1));
  await exercise(sessions[6], reports[6], "Bài hôm nay (mẫu)", TODAY);
  await exercise(sessions[7], reports[7], "Bài hai (mẫu)", day(3), 2);
  await exercise(sessions[7], reports[7], "Bài một (mẫu)", day(3), 1);
  await exercise(sessions[7], reports[7], "Bài cuối tuần (mẫu)", day(6), 3);
  await exercise(sessions[7], reports[7], "Bài tuần sau (mẫu)", day(7), 4);
  // A lesson that was cancelled after its report and homework were written: none listed.
  const cancelled = await session(9, day(-1), "taught", "15");
  const cr = await report(cancelled);
  await exercise(cancelled, cr, "Bài buổi đã hủy (mẫu)", day(2));
  await tx.execute(sql`update class_session set status = 'cancelled' where tenant_id = ${A.id} and id = ${cancelled}`);

  await setRequestContext(tx, anon());
  return { guardianAccount: ga.id, studentAccount: sa.id, an, binh, chi, cuong, dung, className, sessions, cancelled };
}

type Row = { exercise_id: string; class_session_id: string; class_id: string; class_name: string; title: string; due_date: string };
const homework = (tx: Tx, account: string, student: string, from: string | null, to: string | null) =>
  rows<Row>(
    tx,
    sql`select exercise_id, class_session_id, class_id, class_name, title, due_date::text
          from app_portal_student_homework(${account}::uuid, ${student}::uuid, ${from}::date, ${to}::date)`,
  );
const brief = (r: Row[]) => r.map((x) => `${x.due_date} ${x.title}`);

describe("app_portal_student_homework: a child's homework due in a date range (#377 item 1)", () => {
  it("a guardian sees their child's homework due from today to day +6, soonest first, with class name and lesson link", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await homework(tx, f.guardianAccount, f.an, TODAY, day(6));
      expect(brief(r)).toEqual([
        `${TODAY} Bài hôm nay (mẫu)`,
        `${day(3)} Bài một (mẫu)`,
        `${day(3)} Bài hai (mẫu)`,
        `${day(5)} Bài cũ nộp muộn (mẫu)`,
        `${day(6)} Bài cuối tuần (mẫu)`,
      ]);
      expect(new Set(r.map((x) => x.class_name))).toEqual(new Set([f.className]));
      expect(r.find((x) => x.title === "Bài cũ nộp muộn (mẫu)")!.class_session_id).toBe(f.sessions[0]);
      expect(Object.keys(r[0]).sort()).toEqual(["class_id", "class_name", "class_session_id", "due_date", "exercise_id", "title"]);
      // Every lesson link opens the portal lesson page (app_portal_student_lesson answers a row).
      for (const x of r) {
        const opened = await rows(tx, sql`select 1 from app_portal_student_lesson(${f.guardianAccount}::uuid, ${f.an}::uuid, ${x.class_session_id}::uuid)`);
        expect(opened.length).toBe(1);
      }
    });
  });

  it("filters by the range, both ends included; NULL or reversed is empty; more than 31 days is 54000", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      expect(brief(await homework(tx, f.guardianAccount, f.an, day(3), day(3)))).toEqual([`${day(3)} Bài một (mẫu)`, `${day(3)} Bài hai (mẫu)`]);
      expect(brief(await homework(tx, f.guardianAccount, f.an, day(6), day(7)))).toEqual([`${day(6)} Bài cuối tuần (mẫu)`, `${day(7)} Bài tuần sau (mẫu)`]);
      expect(brief(await homework(tx, f.guardianAccount, f.an, day(-1), day(-1)))).toEqual([`${day(-1)} Bài đã quá hạn (mẫu)`]);
      expect(await homework(tx, f.guardianAccount, f.an, day(4), day(4))).toEqual([]);
      expect(await homework(tx, f.guardianAccount, f.an, day(6), TODAY)).toEqual([]);
      expect(await homework(tx, f.guardianAccount, f.an, null, day(6))).toEqual([]);
      expect(await homework(tx, f.guardianAccount, f.an, TODAY, null)).toEqual([]);
      expect((await homework(tx, f.guardianAccount, f.an, TODAY, day(30))).length).toBe(6);
      expect(await codeOf(tx, sql`select * from app_portal_student_homework(${f.guardianAccount}::uuid, ${f.an}::uuid, ${TODAY}::date, ${day(31)}::date)`)).toBe("54000");
    });
  });

  it("follows the homework reminders' rule: no trial place, no place ended before the due date, no cancelled lesson", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      // Binh: trial place on day -1 (session 8's day): no homework even though that lesson's are due this week.
      expect(await homework(tx, f.guardianAccount, f.binh, day(-8), day(22))).toEqual([]);
      // Chi: place ended on day +2: today's homework yes, day +3 and later no.
      expect(brief(await homework(tx, f.guardianAccount, f.chi, TODAY, day(6)))).toEqual([`${TODAY} Bài hôm nay (mẫu)`]);
      // The cancelled lesson's exercise (due day +2) is never listed.
      const all = await homework(tx, f.guardianAccount, f.an, day(-8), day(22));
      expect(all.some((x) => x.class_session_id === f.cancelled)).toBe(false);
      expect(all.length).toBe(7);
    });
  });

  it("another family's child (same class) and the guardian's child through the student account: empty; a student account sees itself", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      expect(await homework(tx, f.guardianAccount, f.cuong, TODAY, day(6))).toEqual([]);
      expect(await homework(tx, f.guardianAccount, f.dung, TODAY, day(6))).toEqual([]);
      expect(await homework(tx, f.studentAccount, f.an, TODAY, day(6))).toEqual([]);
      expect(await homework(tx, f.studentAccount, f.dung, TODAY, day(6))).toHaveLength(5);
      expect(await homework(tx, randomUUID(), f.an, TODAY, day(6))).toEqual([]);
      // A deactivated account sees nothing.
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`update portal_account set status = 'disabled' where tenant_id = ${A.id} and id = ${f.studentAccount}`);
      await setRequestContext(tx, anon());
      expect(await homework(tx, f.studentAccount, f.dung, TODAY, day(6))).toEqual([]);
    });
  });

  it("staff and system contexts get 42501; the anonymous context of another tenant gets nothing", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const call = sql`select * from app_portal_student_homework(${f.guardianAccount}::uuid, ${f.an}::uuid, ${TODAY}::date, ${day(6)}::date)`;
      await setRequestContext(tx, ownerCtx());
      expect(await codeOf(tx, call)).toBe("42501");
      await setRequestContext(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) });
      expect(await codeOf(tx, call)).toBe("42501");
      await setRequestContext(tx, anon(B));
      expect(await rows(tx, call)).toEqual([]);
      // The internal reader stays closed to the app role.
      await setRequestContext(tx, anon());
      expect(await codeOf(tx, sql`select * from app_homework_reminder_items(${TODAY}::date, null, ${f.an}::uuid)`)).toBe("42501");
    });
  });
});

describe("rollback of 0146 (drizzle/down/0146_portal_homework_due.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  type State = { src: string; definer: boolean; config: string[]; grant: boolean } | undefined;
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<NonNullable<State>[]>`
        select p.prosrc as src, p.prosecdef as definer, p.proconfig as config,
               has_function_privilege('iem_app', p.oid, 'EXECUTE') as grant
          from pg_proc p where p.proname = 'app_portal_student_homework' and p.pronamespace = 'public'::regnamespace`
    )[0];

  it("drops the function; the up file re-applies it as a definer with a pinned search_path, granted to the app role only", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await dropAuditRowsOutside(tx, ROLLBACK_0146);
      await tx.unsafe(ROLLBACK_0146);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0146);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ definer: true, grant: true, config: ["search_path=pg_catalog, public, pg_temp"] });
    const text = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/0146_portal_homework_due.sql"), "utf8");
    expect(text).toContain(out.before!.src);
    expect(out.down).toBeUndefined();
    expect(out.up).toEqual(out.before);
  });

  it("is chained: ROLLBACK_0146 runs 0147 first; ROLLBACK_0144 runs it first and REAPPLY_0144 re-applies it last", () => {
    expect(ROLLBACK_0146).toBe(`${ROLLBACK_0147}\n${DOWN_0146}`);
    expect(REAPPLY_0146).toBe(`${UP_0146}\n${REAPPLY_0147}`);
    expect(ROLLBACK_0144).toBe(`${ROLLBACK_0146}\n${DOWN_0144}`);
    expect(REAPPLY_0144).toBe(`${UP_0144}\n${REAPPLY_0146}`);
    expect(ROLLBACK_0144.indexOf(DOWN_0146)).toBeLessThan(ROLLBACK_0144.indexOf(DOWN_0144));
  });
});
