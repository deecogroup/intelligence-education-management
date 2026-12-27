// Homework reminders (issue #129, drizzle/0144_homework_reminders.sql, ADR 0011 §3j): the job's list
// (app_homework_reminders_due) with its send time, on/off switch, one row per student, due date
// and branch, and dedupe; whose homework it is (regular place still running on the due date, not
// paused, not left); what the worker renders at pickup (app_message_render_values: the list read
// again, cancelled when empty or after the due date, the anchor not needed); roles, tenant
// isolation and the rollback.
// Rolled-back transactions on the seeded database as the APP role (the rollback as the owner role).
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { todayIn } from "@/lib/format/date";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { TENANT_SETTINGS } from "@/lib/settings/registry";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0142, REAPPLY_0142, ROLLBACK_0142, UP_0142 } from "./rollback-0142";
import { CLEAR_0143, DOWN_0143, REAPPLY_0143, ROLLBACK_0143, UP_0143 } from "./rollback-0143";
import { DOWN_0144, REAPPLY_0144, ROLLBACK_0144, UP_0144 } from "./rollback-0144";
import { REAPPLY_0146, ROLLBACK_0146 } from "./rollback-0146";
import { REAPPLY_0140, ROLLBACK_0140 } from "./rollback-0140";
import { REAPPLY_0139, ROLLBACK_0139 } from "./rollback-0139";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const user = (role: StaffRole, t: Tenant = A) => t.users.find((u) => u.role === role)!;
const staff = (role: StaffRole, t: Tenant = A): RequestContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const system = (t: Tenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const TEACHER = A.records.schedule.teachers.find((t) => t.branchIds.includes(B1) && t.branchIds.includes(B2)) ?? A.records.schedule.teachers.find((t) => t.branchIds.includes(B1))!;
const TZ = "Asia/Ho_Chi_Minh";
const TODAY = todayIn(TZ);
const day = (n: number, from = TODAY) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const TOMORROW = day(1);
/** A tenant-local wall time on `date` (the seed tenants use Asia/Ho_Chi_Minh, UTC+7 all year). */
const at = (date: string, hhmm: string) => `${date}T${hhmm}:00+07:00`;
const OCCASION = `due_${TOMORROW.replaceAll("-", "")}`;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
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
type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: Q) => (await rows<T>(tx, q))[0];
async function sqlstate(tx: Tx, q: Q): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => sp.execute(q));
    return null;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "?";
  }
}
const noJobs: JobSender = { sendDeliver: async () => {} } as unknown as JobSender;
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

let seq = 0;
/** As the owner: a class at `branchId` with one taught session (an hour ago, or `daysAgo` days earlier) and its lesson report. */
async function lesson(tx: Tx, branchId = B1, name?: string, daysAgo = 0) {
  await as(tx, staff("owner"));
  const code = `HW-${++seq}-${Date.now().toString(36)}`;
  const c = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${branchId}, ${STARTERS.id}, ${code}, ${name ?? `Lớp ${code} (Mẫu)`}, ${TEACHER.id}, ${day(-20)}::date, 12, 'open') returning id`,
  );
  const s = await one<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
        values (${A.id}, ${branchId}, ${c.id}, 1, now() - interval '60 minutes' - ${daysAgo} * interval '1 day',
                now() - interval '5 minutes' - ${daysAgo} * interval '1 day', ${TEACHER.id}, 'taught')
        returning id`,
  );
  const r = await one<{ id: string }>(
    tx,
    sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic)
        values (${A.id}, ${branchId}, ${s.id}, ${c.id}, 'Chủ đề thử (mẫu)') returning id`,
  );
  return { classId: c.id, sessionId: s.id, reportId: r.id, branchId };
}
type Lesson = Awaited<ReturnType<typeof lesson>>;
/** As the owner: an exercise of the lesson due on `due`. */
async function exercise(tx: Tx, l: Lesson, title: string, due = TOMORROW, sort = 1) {
  await as(tx, staff("owner"));
  return (
    await one<{ id: string }>(
      tx,
      sql`insert into exercise (tenant_id, branch_id, class_session_id, lesson_report_id, title, sort_order, due_date)
          values (${A.id}, ${l.branchId}, ${l.sessionId}, ${l.reportId}, ${title}, ${sort}, ${due}::date) returning id`,
    )
  ).id;
}
/** As the owner: a new student of the lesson's branch with an enrolment and a place in its class. */
async function student(tx: Tx, l: Lesson, o: { leftOn?: string; tag?: "regular" | "trial" } = {}) {
  await as(tx, staff("owner"));
  const code = `HWS-${++seq}-${Date.now().toString(36)}`;
  const s = await one<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
        values (${A.id}, ${l.branchId}, ${code}, ${`Học Viên Bài Tập ${code} (Mẫu)`}, 'enrolled') returning id`,
  );
  const placeId = await join(tx, l, s.id, o);
  return { studentId: s.id, placeId };
}
async function join(tx: Tx, l: Lesson, studentId: string, o: { leftOn?: string; tag?: "regular" | "trial" } = {}) {
  await as(tx, staff("owner"));
  let enrolmentId: string | null = null;
  if ((o.tag ?? "regular") === "regular") {
    enrolmentId = (
      await one<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${l.branchId}, ${studentId}, ${STARTERS.id}, ${day(-20)}::date) returning id`,
      )
    ).id;
  }
  const joined = o.tag === "trial" ? TODAY : day(-20);
  const left = o.tag === "trial" ? TODAY : (o.leftOn ?? null);
  return (
    await one<{ id: string }>(
      tx,
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
          values (${A.id}, ${l.branchId}, ${l.classId}, ${enrolmentId}, ${studentId}, ${joined}::date, ${left}::date, ${o.tag ?? "regular"}) returning id`,
    )
  ).id;
}
type Due = { branch_id: string; student_id: string; exercise_id: string; due_on: string; occasion: string; exercise_count: number };
async function due(tx: Tx, atIso: string | null, t: Tenant = A): Promise<Due[]> {
  await as(tx, system(t));
  const r = await rows<Due>(tx, sql`select branch_id, student_id, exercise_id, due_on::text, occasion, exercise_count from app_homework_reminders_due(${atIso}::timestamptz)`);
  await as(tx, staff("owner", t));
  return r;
}
const forStudent = (r: Due[], studentId: string) => r.filter((x) => x.student_id === studentId);
async function file(tx: Tx, r: Due) {
  await as(tx, system());
  const id = (await enqueueMessage(
    tx,
    system(),
    { type: "homework_reminder", branchId: r.branch_id, studentId: r.student_id, recipient: { kind: "student" }, relatedId: r.exercise_id, occasion: r.occasion },
    noJobs,
  ))!;
  await as(tx, staff("owner"));
  return id;
}
async function setting(tx: Tx, key: string, value: unknown) {
  await as(tx, staff("owner"));
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}
type Rendered = {
  related_ok: boolean;
  cancelled: boolean;
  class_name: string | null;
  due_date: string | null;
  class_session_id: string | null;
  session_starts_at: string | null;
  exercise_count: number | null;
  exercise_titles: string[] | null;
  student_name: string | null;
};
async function render(tx: Tx, messageId: string): Promise<Rendered> {
  await as(tx, system());
  const v = await one<Rendered>(
    tx,
    sql`select related_ok, cancelled, class_name, due_date::text, class_session_id, session_starts_at::text, exercise_count, exercise_titles, student_name
          from app_message_render_values(${messageId})`,
  );
  await as(tx, staff("owner"));
  return v;
}

describe("app_homework_reminders_due: when (#129 AC1, AC3; defaults rows 53, 62, 354)", () => {
  it("lists tomorrow's homework from the send time (default 18:00 local) until midnight, never late or early", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      await exercise(tx, l, "Bài 1 (mẫu)");
      await exercise(tx, l, "Bài sau (mẫu)", day(2));
      await exercise(tx, l, "Bài hôm nay (mẫu)", TODAY);
      const s = await student(tx, l);
      const n = async (when: string) => forStudent(await due(tx, when), s.studentId).map((x) => `${x.due_on}:${x.exercise_count}`);
      return {
        s1759: await n(at(TODAY, "17:59")),
        s1800: await n(at(TODAY, "18:00")),
        s2359: await n(at(TODAY, "23:59")),
        // The evening before the day after tomorrow: only that day's homework.
        next: await n(at(TOMORROW, "18:30")),
        // The morning of the due day: nothing (never sent late).
        dueDay: await n(at(TOMORROW, "08:00")),
      };
    });
    expect(r).toEqual({ s1759: [], s1800: [`${TOMORROW}:1`], s2359: [`${TOMORROW}:1`], next: [`${day(2)}:1`], dueDay: [] });
  });

  it("follows messaging.homework_reminder_minute and refuses a malformed value (22023)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      await exercise(tx, l, "Bài 1 (mẫu)");
      const s = await student(tx, l);
      await setting(tx, "messaging.homework_reminder_minute", 1200); // 20:00
      const n = async (when: string) => forStudent(await due(tx, when), s.studentId).length;
      const out = { s1900: await n(at(TODAY, "19:00")), s2000: await n(at(TODAY, "20:00")) };
      await setting(tx, "messaging.homework_reminder_minute", 1440);
      await as(tx, system());
      const bad = await sqlstate(tx, sql`select * from app_homework_reminders_due(${at(TODAY, "20:00")}::timestamptz)`);
      return { ...out, bad };
    });
    expect(r).toEqual({ s1900: 0, s2000: 1, bad: "22023" });
    expect(TENANT_SETTINGS["messaging.homework_reminder_minute"]).toMatchObject({ kind: "minute_of_day", default: 1080, db: "app_setting_int", defaultsRow: 62 });
  });

  it("lists nothing when the homework reminder type is switched off (AC3)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      await exercise(tx, l, "Bài 1 (mẫu)");
      const s = await student(tx, l);
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by)
                           values (${A.id}, 'homework_reminder', false, ${user("owner").id})
                           on conflict (tenant_id, message_type) do update set enabled = false, updated_by = excluded.updated_by`);
      const off = forStudent(await due(tx, at(TODAY, "18:00")), s.studentId).length;
      await tx.execute(sql`update message_setting set enabled = true where tenant_id = ${A.id} and message_type = 'homework_reminder'`);
      const on = forStudent(await due(tx, at(TODAY, "18:00")), s.studentId).length;
      return { off, on };
    });
    expect(r).toEqual({ off: 0, on: 1 });
  });
});

describe("app_homework_reminders_due: one message per student and due date (#129 AC2)", () => {
  it("groups every exercise due that day for a student, anchored on the first, and never mixes students", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l1 = await lesson(tx);
      const l2 = await lesson(tx);
      const second = await exercise(tx, l1, "Bài 2 (mẫu)", TOMORROW, 2);
      const first = await exercise(tx, l1, "Bài 1 (mẫu)", TOMORROW, 1);
      await exercise(tx, l2, "Bài lớp hai (mẫu)");
      const both = await student(tx, l1);
      await join(tx, l2, both.studentId);
      const only1 = await student(tx, l1);
      const rowsNow = await due(tx, at(TODAY, "18:05"));
      return { first, second, both: forStudent(rowsNow, both.studentId), only1: forStudent(rowsNow, only1.studentId) };
    });
    expect(r.both).toHaveLength(1);
    expect(r.both[0]).toMatchObject({ branch_id: B1, due_on: TOMORROW, occasion: OCCASION, exercise_count: 3 });
    // Two sessions started at the same time in this fixture: the anchor is one of class 1's first exercises.
    expect(r.only1).toEqual([{ branch_id: B1, student_id: r.only1[0].student_id, exercise_id: r.first, due_on: TOMORROW, occasion: OCCASION, exercise_count: 2 }]);
  });

  it("files once per student, due date and branch: a job reminder in any status is not listed again", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      await exercise(tx, l, "Bài 1 (mẫu)");
      const s = await student(tx, l);
      const [row] = forStudent(await due(tx, at(TODAY, "18:00")), s.studentId);
      const id = await file(tx, row);
      const again = await file(tx, row); // the idempotency key
      const after = forStudent(await due(tx, at(TODAY, "18:10")), s.studentId).length;
      // A second exercise added later the same evening: still no second reminder.
      await exercise(tx, l, "Bài thêm (mẫu)", TOMORROW, 2);
      const later = forStudent(await due(tx, at(TODAY, "21:00")), s.studentId).length;
      await as(tx, system());
      await tx.execute(sql`update message set status = 'cancelled' where id = ${id}`);
      const cancelled = forStudent(await due(tx, at(TODAY, "21:05")), s.studentId).length;
      return { filed: !!id, again, after, later, cancelled };
    });
    expect(r).toEqual({ filed: true, again: null, after: 0, later: 0, cancelled: 0 });
  });
});

describe("app_homework_reminder_items: whose homework it is (defaults rows 354, 355)", () => {
  it("only students with a regular place still running on the due date, not paused, not left", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      await exercise(tx, l, "Bài 1 (mẫu)");
      const stays = await student(tx, l, { leftOn: TOMORROW }); // last day = the due date: still listed
      const leaves = await student(tx, l, { leftOn: TODAY }); // leaves before the due date
      const trial = await student(tx, l, { tag: "trial" });
      const paused = await student(tx, l);
      const gone = await student(tx, l);
      await tx.execute(sql`update student set status = 'left' where id = ${gone.studentId}`);
      const [{ enrolment_id }] = await rows<{ enrolment_id: string }>(tx, sql`select enrolment_id from class_enrolment where id = ${paused.placeId}`);
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason, status, created_by)
                           values (${A.id}, ${B1}, ${enrolment_id}, ${TOMORROW}::date, ${day(5)}::date, 'Nghỉ thử (mẫu)', 'active', ${user("owner").id})`);
      const listed = new Set((await due(tx, at(TODAY, "18:00"))).map((x) => x.student_id));
      return {
        stays: listed.has(stays.studentId),
        leaves: listed.has(leaves.studentId),
        trial: listed.has(trial.studentId),
        paused: listed.has(paused.studentId),
        gone: listed.has(gone.studentId),
      };
    });
    expect(r).toEqual({ stays: true, leaves: false, trial: false, paused: false, gone: false });
  });

  it("is internal: the app role cannot call it", async () => {
    const code = await inRollback(system(), (tx) => sqlstate(tx, sql`select * from app_homework_reminder_items(current_date, null, null)`));
    expect(code).toBe("42501");
  });
});

describe("app_message_render_values for a homework reminder (#129 AC2; cancellation)", () => {
  it("lists the student's exercises again at pickup; removed ones drop out, the anchor is not needed; empty = cancelled", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l1 = await lesson(tx, B1, "HW Lớp Một (Mẫu)");
      const l2 = await lesson(tx, B1, "HW Lớp Hai (Mẫu)");
      const a = await exercise(tx, l1, "Đọc trang 12 (mẫu)", TOMORROW, 1);
      await exercise(tx, l1, "Viết đoạn văn (mẫu)", TOMORROW, 2);
      const c = await exercise(tx, l2, "Nghe bài 3 (mẫu)");
      const s = await student(tx, l1);
      await join(tx, l2, s.studentId);
      await student(tx, l1); // a classmate: never in this student's message
      const [row] = forStudent(await due(tx, at(TODAY, "18:00")), s.studentId);
      const id = await file(tx, row);
      const full = await render(tx, id);
      await as(tx, staff("owner"));
      await tx.execute(sql`delete from exercise where id = ${row.exercise_id}`); // the anchor
      const noAnchor = await render(tx, id);
      await as(tx, staff("owner"));
      await tx.execute(sql`delete from exercise where lesson_report_id = ${l1.reportId}`);
      await tx.execute(sql`update exercise set due_date = ${day(3)}::date where id = ${c}`);
      const none = await render(tx, id);
      return { anchor: row.exercise_id, a, c, full, noAnchor, none, l1, l2 };
    });
    expect(r.full).toMatchObject({ related_ok: true, cancelled: false, due_date: TOMORROW, session_starts_at: null, exercise_count: 3 });
    expect(r.full.exercise_titles).toHaveLength(3);
    expect([r.a, r.c]).toContain(r.anchor);
    expect(r.full.class_name!.split(", ").sort()).toEqual(["HW Lớp Hai (Mẫu)", "HW Lớp Một (Mẫu)"]);
    expect([r.l1.sessionId, r.l2.sessionId]).toContain(r.full.class_session_id);
    expect(r.noAnchor).toMatchObject({ related_ok: true, cancelled: false, exercise_count: 2 });
    expect(r.none).toMatchObject({ related_ok: true, cancelled: true, exercise_count: 0, class_name: null, class_session_id: null });
  });

  it("is cancelled when the student leaves the class before the due date", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      await exercise(tx, l, "Bài 1 (mẫu)");
      const s = await student(tx, l);
      const [row] = forStudent(await due(tx, at(TODAY, "18:00")), s.studentId);
      const id = await file(tx, row);
      await as(tx, staff("owner"));
      await tx.execute(sql`update class_enrolment set left_on = ${TODAY}::date where id = ${s.placeId}`);
      return render(tx, id);
    });
    expect(r).toMatchObject({ related_ok: true, cancelled: true, exercise_count: 0 });
  });

  it("a job reminder still pending after its due date is cancelled; on the due day it may still go (defaults row 354)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx, B1, undefined, 3);
      const yesterday = await exercise(tx, l, "Bài hôm qua (mẫu)", day(-1));
      const today = await exercise(tx, l, "Bài hôm nay (mẫu)", TODAY);
      const s = await student(tx, l);
      // Filed on time and then held (staff approval, worker down): rendered as it would be today.
      const held = async (exerciseId: string, dueOn: string) =>
        render(
          tx,
          await file(tx, { branch_id: B1, student_id: s.studentId, exercise_id: exerciseId, due_on: dueOn, occasion: `due_${dueOn.replaceAll("-", "")}`, exercise_count: 1 }),
        );
      return { late: await held(yesterday, day(-1)), dueDay: await held(today, TODAY) };
    });
    // The list is not empty: only the date cancels it.
    expect(r.late).toMatchObject({ related_ok: true, cancelled: true, due_date: day(-1), exercise_count: 1 });
    expect(r.dueDay).toMatchObject({ related_ok: true, cancelled: false, due_date: TODAY, exercise_count: 1 });
  });

  it("a staff request about one exercise keeps its own values, with a count of one", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx, B1, "HW Lớp Tay (Mẫu)");
      const x = await exercise(tx, l, "Bài tay (mẫu)", day(4));
      const s = await student(tx, l);
      const id = (await enqueueMessage(tx, staff("owner"), { type: "homework_reminder", branchId: B1, studentId: s.studentId, recipient: { kind: "student" }, relatedId: x }, noJobs))!;
      await as(tx, system());
      const [m] = await rows<{ id: string }>(tx, sql`select id from message where student_id = ${s.studentId} and message_type = 'homework_reminder'`);
      return { queued: !!id || !!m, v: await render(tx, m.id) };
    });
    expect(r.v).toMatchObject({ related_ok: true, cancelled: false, due_date: day(4), class_name: "HW Lớp Tay (Mẫu)", exercise_count: 1, exercise_titles: ["Bài tay (mẫu)"] });
  });

  it("other types get no exercise values", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      const s = await student(tx, l);
      await as(tx, system());
      const id = (await enqueueMessage(tx, system(), { type: "lesson_report_ready", branchId: B1, studentId: s.studentId, recipient: { kind: "student" }, relatedId: l.reportId }, noJobs))!;
      return render(tx, id);
    });
    expect(r).toMatchObject({ related_ok: true, exercise_count: null, exercise_titles: null });
  });
});

describe("roles and tenant isolation", () => {
  it("only the system actor lists reminders (42501 homework_reminders_role); staff of every role are refused", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const out: Record<string, string | null> = {};
      for (const role of ["owner", "branch_manager", "teacher", "sales"] as const) {
        await as(tx, staff(role));
        out[role] = await sqlstate(tx, sql`select * from app_homework_reminders_due(null)`);
      }
      return out;
    });
    expect(r).toEqual({ owner: "42501", branch_manager: "42501", teacher: "42501", sales: "42501" });
  });

  it("center B's job never lists center A's students, and A's message never renders for B", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const l = await lesson(tx);
      await exercise(tx, l, "Bài 1 (mẫu)");
      const s = await student(tx, l);
      const [row] = forStudent(await due(tx, at(TODAY, "18:00")), s.studentId);
      const id = await file(tx, row);
      const inB = await due(tx, at(TODAY, "18:00"), B);
      await as(tx, system(B));
      const rendered = await rows(tx, sql`select * from app_message_render_values(${id})`);
      return { inB: inB.filter((x) => x.student_id === s.studentId).length, rendered: rendered.length };
    });
    expect(r).toEqual({ inB: 0, rendered: 0 });
  });
});

describe("rollback of 0144 (drizzle/down/0144_homework_reminders.sql)", () => {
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
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  /** The body between `AS $$` and `$$;` of `CREATE [OR REPLACE] FUNCTION name(` in a migration file. */
  const body = (file: string, name: string) => {
    const text = readFileSync(path.join(DIR, file), "utf8");
    const at = text.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION ${name}\\(`));
    const start = text.indexOf("$$", at) + 2;
    return text.slice(start, text.indexOf("$$;", start));
  };
  type State = { src: string; definer: boolean; config: string[]; owner: string; grant: boolean; result: string };
  const state = async (tx: postgres.TransactionSql): Promise<State> => {
    const [x] = await tx<State[]>`
      select p.prosrc as src, p.prosecdef as definer, p.proconfig as config, pg_get_userbyid(p.proowner) as owner,
             has_function_privilege('iem_app', p.oid, 'EXECUTE') as grant, pg_get_function_result(p.oid) as result
        from pg_proc p where p.proname = 'app_message_render_values' and p.pronamespace = 'public'::regnamespace`;
    return x;
  };
  const fns = async (tx: postgres.TransactionSql) =>
    (await tx<{ n: string }[]>`select proname as n from pg_proc where pronamespace = 'public'::regnamespace and proname like 'app_homework_reminder%' order by 1`).map((x) => x.n);

  it("drops the job's functions and restores 0139's render values verbatim (definer, search_path, grant); the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      const fnsBefore = await fns(tx);
      await tx.unsafe(ROLLBACK_0144);
      const down = await state(tx);
      const fnsDown = await fns(tx);
      await tx.unsafe(REAPPLY_0144);
      return { before, fnsBefore, down, fnsDown, up: await state(tx), fnsUp: await fns(tx) };
    });
    if (out instanceof Error) throw out;
    const previous = body("0139_renewal_reminders.sql", "app_message_render_values");
    // 0174 (#313) replaces the function again; its down script restores 0144's.
    expect(out.before.src).toBe(body("0174_trial_confirmation_per_booking.sql", "app_message_render_values"));
    expect(body("down/0174_trial_confirmation_per_booking.sql", "app_message_render_values")).toBe(
      body("0144_homework_reminders.sql", "app_message_render_values"),
    );
    expect(out.before.result).toContain("exercise_count integer, exercise_titles text[]");
    expect(out.down.src).toBe(previous);
    expect(out.down.result).not.toContain("exercise_count");
    expect(out.down).toMatchObject({ definer: true, grant: true, owner: out.before.owner, config: out.before.config });
    expect(body("down/0144_homework_reminders.sql", "app_message_render_values")).toBe(previous);
    expect(out.fnsBefore).toEqual(["app_homework_reminder_items", "app_homework_reminders_due"]);
    expect(out.fnsDown).toEqual([]);
    expect(out.up).toEqual(out.before);
    expect(out.fnsUp).toEqual(out.fnsBefore);
  });

  it("runs after 0146 (newer), ROLLBACK_0143 runs it first, REAPPLY_0143 re-applies it last, and older chains reach it once, through 0143", () => {
    expect(ROLLBACK_0144).toBe(`${ROLLBACK_0146}\n${DOWN_0144}`);
    expect(REAPPLY_0144).toBe(`${UP_0144}\n${REAPPLY_0146}`);
    expect(ROLLBACK_0143).toBe(`${ROLLBACK_0144}\n${CLEAR_0143}\n${DOWN_0143}`);
    expect(REAPPLY_0143).toBe(`${UP_0143}\n${REAPPLY_0144}`);
    expect(ROLLBACK_0142).toBe(`${ROLLBACK_0143}\n${DOWN_0142}`);
    expect(REAPPLY_0142).toBe(`${UP_0142}\n${REAPPLY_0143}`);
    for (const chain of [ROLLBACK_0143, ROLLBACK_0142, ROLLBACK_0140, ROLLBACK_0139]) {
      expect(chain.startsWith(ROLLBACK_0144)).toBe(true);
      expect(chain.split(DOWN_0144).length).toBe(2);
      expect(chain.indexOf(DOWN_0144)).toBeLessThan(chain.indexOf(DOWN_0143));
    }
    for (const chain of [REAPPLY_0143, REAPPLY_0142, REAPPLY_0140, REAPPLY_0139]) {
      expect(chain.endsWith(REAPPLY_0144)).toBe(true);
      expect(chain.split(UP_0144).length).toBe(2);
      expect(chain.indexOf(UP_0144)).toBeGreaterThan(chain.indexOf(UP_0143));
    }
  });
});
