// Portal lessons (issue #95): a child's lesson reports with their homework, and how far each
// class is through the syllabus. Runs as the anonymous actor of the center with the signed-in
// portal account id (ADR 0010), only through the definers of migration 0031
// (architecture.md "Migrated: portal lessons"): app_portal_student_lessons,
// app_portal_student_lesson, app_portal_student_syllabus_progress. They answer for the account's eligible students
// only and refuse any staff context (42501), so another family's child or lesson is not_found
// (AC5: 404, no hint it exists).
//
// What a family sees: the report's topic, what was covered and what is left, materials (http(s)
// links only), the teacher's note, the exercises with due dates, and the child's own attendance
// status (AC4: a child who missed the lesson still sees it). Never attendance notes, staff
// names, other students or money.
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { formatTimeRange } from "@/lib/format/date";
import {
  CONTENT_PARTS,
  readCarryOver,
  type ContentPart,
} from "@/features/lesson-reports/form";
import { readMaterials, type Material } from "@/features/syllabus/schema";
import { readPortalExercises, type PortalExercise, type PortalLessonsCursor } from "./format";

export { cursorParam, parseCursor, type PortalExercise, type PortalLessonsCursor } from "./format";
import {
  portalChildren,
  portalTimeZone,
} from "@/features/portal-timetable/service";
import {
  selectChild,
  showChildSwitcher,
  type PortalChild,
} from "@/features/portal-timetable/selection";
import type { HomeworkRow } from "@/features/portal-home/format";
import { toLocal } from "@/features/classes/plan";

/** Lessons per page of the list. */
export const LESSONS_PAGE = 20;

export type AttendanceStatus = "present" | "absent" | "late" | "excused";
const STATUSES = new Set<string>(["present", "absent", "late", "excused"]);
const status = (v: string | null): AttendanceStatus | null =>
  v && STATUSES.has(v) ? (v as AttendanceStatus) : null;

export type PortalLessonItem = {
  sessionId: string;
  className: string;
  /** `yyyy-mm-dd`, local. */
  date: string;
  time: string;
  topic: string;
  partial: boolean;
  exerciseCount: number;
  attendance: AttendanceStatus | null;
};


type Base = {
  kind: "guardian" | "student";
  children: PortalChild[];
  showSwitcher: boolean;
};

export type PortalLessons =
  | { status: "not_found" }
  | (Base & {
      status: "ok";
      child: PortalChild | null;
      items: PortalLessonItem[];
      next: PortalLessonsCursor | null;
    });

type Account = { portalAccountId: string; kind: "guardian" | "student" };

async function child(
  tx: Tx,
  account: Account,
  requested: string | string[] | undefined,
) {
  const children = await portalChildren(tx, account.portalAccountId);
  const selection = selectChild(children, requested);
  return {
    children,
    selection,
    base: {
      kind: account.kind,
      children,
      showSwitcher: showChildSwitcher(account.kind, children),
    },
  };
}

type LessonRow = {
  class_session_id: string;
  class_name: string;
  starts_at: string | Date;
  ends_at: string | Date;
  session_day: string | Date;
  topic: string;
  coverage: string;
  exercise_count: number;
  attendance_status: string | null;
};

const day = (v: string | Date) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);


async function lessonRows(
  tx: Tx,
  portalAccountId: string,
  studentId: string,
  before: PortalLessonsCursor | null,
  limit: number,
): Promise<LessonRow[]> {
  return (await tx.execute(sql`
    select class_session_id, class_name, starts_at, ends_at, session_day, topic, coverage, exercise_count, attendance_status
      from app_portal_student_lessons(${portalAccountId}::uuid, ${studentId}::uuid,
                                      ${before?.startsAt ?? null}::timestamptz, ${before?.sessionId ?? null}::uuid, ${limit}::integer)`)) as unknown as LessonRow[];
}

function toLessonItem(r: LessonRow, timeZone: string): PortalLessonItem {
  return {
    sessionId: r.class_session_id,
    className: r.class_name,
    date: day(r.session_day),
    time: formatTimeRange(toLocal(new Date(r.starts_at), timeZone).time, toLocal(new Date(r.ends_at), timeZone).time),
    topic: r.topic,
    partial: r.coverage === "partial",
    exerciseCount: Number(r.exercise_count),
    attendance: status(r.attendance_status),
  };
}

/**
 * The portal home (#176): the child's newest lessons with a report, in one query. The caller has
 * already checked `studentId` against app_portal_children; the definer checks it again.
 */
export async function portalRecentLessons(
  tx: Tx,
  account: Account,
  studentId: string,
  timeZone: string,
  limit: number,
): Promise<PortalLessonItem[]> {
  return (await lessonRows(tx, account.portalAccountId, studentId, null, limit)).map((r) => toLessonItem(r, timeZone));
}

/** Homework of the child due from `from` to `to` (both included, `YYYY-MM-DD`), soonest first (#377, migration 0146). */
export async function portalHomeworkDue(
  tx: Tx,
  account: Account,
  studentId: string,
  from: string,
  to: string,
): Promise<HomeworkRow[]> {
  const rows = (await tx.execute(sql`
    select exercise_id, class_session_id, class_name, title, due_date::text as due_date
      from app_portal_student_homework(${account.portalAccountId}::uuid, ${studentId}::uuid, ${from}::date, ${to}::date)`)) as unknown as {
    exercise_id: string;
    class_session_id: string;
    class_name: string;
    title: string;
    due_date: string;
  }[];
  return rows.map((r) => ({ exerciseId: r.exercise_id, classSessionId: r.class_session_id, className: r.class_name, title: r.title, dueDate: r.due_date }));
}

/** AC1: the child's lessons with a saved report, newest first, one page. */
export async function loadPortalLessons(
  tx: Tx,
  account: Account,
  requested: string | string[] | undefined,
  before: PortalLessonsCursor | null,
): Promise<PortalLessons> {
  const { selection, base } = await child(tx, account, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  if (selection.status === "none")
    return { status: "ok", ...base, child: null, items: [], next: null };
  const timeZone = await portalTimeZone(tx);
  const rows = await lessonRows(tx, account.portalAccountId, selection.child.studentId, before, LESSONS_PAGE + 1);
  const page = rows.slice(0, LESSONS_PAGE);
  const items = page.map((r) => toLessonItem(r, timeZone));
  const last = page[page.length - 1];
  return {
    status: "ok",
    ...base,
    child: selection.child,
    items,
    next:
      rows.length > LESSONS_PAGE && last
        ? {
            startsAt: new Date(last.starts_at).toISOString(),
            sessionId: last.class_session_id,
          }
        : null,
  };
}


export type PortalLessonDetail = {
  sessionId: string;
  className: string;
  courseName: string;
  date: string;
  time: string;
  topic: string;
  partial: boolean;
  lesson: { sequenceNo: number; title: string } | null;
  covered: Partial<Record<ContentPart, string>>;
  left: {
    parts: Partial<Record<ContentPart, string>>;
    note: string | null;
  } | null;
  materials: Material[];
  teacherNote: string | null;
  /** AI helped write the note (#699): the page says so under it. */
  aiAssisted: boolean;
  attendance: AttendanceStatus | null;
  exercises: PortalExercise[];
};

type DetailRow = {
  class_session_id: string;
  class_name: string;
  course_name: string;
  starts_at: string | Date;
  ends_at: string | Date;
  session_day: string | Date;
  topic: string;
  coverage: string;
  covered_content: unknown;
  carry_over: unknown;
  materials: unknown;
  teacher_note: string | null;
  ai_assisted: boolean;
  lesson_sequence_no: number | null;
  lesson_title: string | null;
  attendance_status: string | null;
  exercises: unknown;
};


function readCovered(v: unknown): Partial<Record<ContentPart, string>> {
  const out: Partial<Record<ContentPart, string>> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const p of CONTENT_PARTS) {
    const s = (v as Record<string, unknown>)[p];
    if (typeof s === "string" && s) out[p] = s;
  }
  return out;
}

/** AC2, AC4, AC5: one lesson of the child; null when not theirs (404). */
export async function loadPortalLesson(
  tx: Tx,
  account: Account,
  requested: string | string[] | undefined,
  sessionId: string,
): Promise<(Base & { child: PortalChild; lesson: PortalLessonDetail }) | null> {
  const { selection, base } = await child(tx, account, requested);
  if (selection.status !== "ok") return null;
  const timeZone = await portalTimeZone(tx);
  const [r] = (await tx.execute(sql`
    select class_session_id, class_name, course_name, starts_at, ends_at, session_day, topic, coverage, covered_content,
           carry_over, materials, teacher_note, ai_assisted, lesson_sequence_no, lesson_title, attendance_status, exercises
      from app_portal_student_lesson(${account.portalAccountId}::uuid, ${selection.child.studentId}::uuid, ${sessionId}::uuid)`)) as unknown as DetailRow[];
  if (!r) return null;
  const partial = r.coverage === "partial";
  return {
    ...base,
    child: selection.child,
    lesson: {
      sessionId: r.class_session_id,
      className: r.class_name,
      courseName: r.course_name,
      date: day(r.session_day),
      time: formatTimeRange(
        toLocal(new Date(r.starts_at), timeZone).time,
        toLocal(new Date(r.ends_at), timeZone).time,
      ),
      topic: r.topic,
      partial,
      lesson:
        r.lesson_title !== null && r.lesson_sequence_no !== null
          ? { sequenceNo: Number(r.lesson_sequence_no), title: r.lesson_title }
          : null,
      covered: readCovered(r.covered_content),
      left: partial ? readCarryOver(r.carry_over) : null,
      // Only http(s) links reach the page, whoever stored them.
      materials: readMaterials(r.materials),
      teacherNote: r.teacher_note,
      aiAssisted: r.ai_assisted === true && !!r.teacher_note?.trim(),
      attendance: status(r.attendance_status),
      exercises: readPortalExercises(r.exercises),
    },
  };
}

export type ProgressMark = "done" | "next" | "upcoming";
export type PortalProgressClass = {
  classId: string;
  className: string;
  courseName: string;
  doneCount: number;
  lessons: {
    lessonId: string;
    sequenceNo: number;
    title: string;
    mark: ProgressMark;
    doneOn: string | null;
  }[];
};

export type PortalProgress =
  | { status: "not_found" }
  | (Base & {
      status: "ok";
      child: PortalChild | null;
      classes: PortalProgressClass[];
    });

type ProgressRow = {
  class_id: string;
  class_name: string;
  course_name: string;
  syllabus_lesson_id: string;
  sequence_no: number;
  title: string;
  mark: string;
  done_on: string | Date | null;
};

/** AC3: every lesson of each current class's course, marked done, next or upcoming. */
export async function loadPortalProgress(
  tx: Tx,
  account: Account,
  requested: string | string[] | undefined,
): Promise<PortalProgress> {
  const { selection, base } = await child(tx, account, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  if (selection.status === "none")
    return { status: "ok", ...base, child: null, classes: [] };
  const rows = (await tx.execute(sql`
    select class_id, class_name, course_name, syllabus_lesson_id, sequence_no, title, mark, done_on
      from app_portal_student_syllabus_progress(${account.portalAccountId}::uuid, ${selection.child.studentId}::uuid)`)) as unknown as ProgressRow[];
  const classes = new Map<string, PortalProgressClass>();
  for (const r of rows) {
    let c = classes.get(r.class_id);
    if (!c) {
      c = {
        classId: r.class_id,
        className: r.class_name,
        courseName: r.course_name,
        doneCount: 0,
        lessons: [],
      };
      classes.set(r.class_id, c);
    }
    const mark: ProgressMark =
      r.mark === "done" ? "done" : r.mark === "next" ? "next" : "upcoming";
    if (mark === "done") c.doneCount += 1;
    c.lessons.push({
      lessonId: r.syllabus_lesson_id,
      sequenceNo: Number(r.sequence_no),
      title: r.title,
      mark,
      doneOn: r.done_on ? day(r.done_on) : null,
    });
  }
  return {
    status: "ok",
    ...base,
    child: selection.child,
    classes: [...classes.values()],
  };
}
