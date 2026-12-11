// Portal home timetable (issue #44): a parent's children with a switcher, and the selected
// child's current classes and next sessions; a student account sees itself only.
//
// Runs as the anonymous actor of the center with the signed-in portal account id (ADR 0010),
// only through the definer functions of migration 0015 (architecture.md "Migrated: schedule
// chain"): app_portal_children, app_portal_student_classes and app_portal_student_sessions.
// Portal code never reads the schedule tables directly. Those functions answer for the
// account's eligible students only, and refuse any staff context (42501).
//
// What a family sees (AC5): class, course, branch and room names, the teacher's display name
// (glossary `displayName`; null when not set, never the full name: #218, migration 0035), dates
// and times. No other staff, no other students, no money.
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { scheduleMessagesEnabled } from "@/lib/messaging/schedule-messages-flag";
import { toSessionView, withChange, type PortalSessionChange, type PortalSessionView } from "./format";
import { selectChild, showChildSwitcher, type PortalChild } from "./selection";

/** AC2: how many upcoming sessions the home shows. */
export const UPCOMING_SESSIONS = 10;

const DEFAULT_TIME_ZONE = "Asia/Ho_Chi_Minh";

export type PortalClassView = {
  classId: string;
  className: string;
  courseName: string;
  branchName: string;
  roomName: string | null;
  teacherName: string | null;
};

export type PortalTimetable =
  | { status: "not_found" }
  | {
      status: "ok";
      kind: "guardian" | "student";
      children: PortalChild[];
      showSwitcher: boolean;
      /** Null when the account sees no student right now. */
      child: PortalChild | null;
      classes: PortalClassView[];
      sessions: PortalSessionView[];
    };

type ChildRow = { student_id: string; full_name: string };
type ClassRow = {
  class_id: string;
  class_name: string;
  course_name: string;
  branch_name: string;
  room_name: string | null;
  teacher_display_name: string | null;
};
type SessionRow = {
  class_session_id: string;
  class_name: string;
  starts_at: string | Date;
  ends_at: string | Date;
  status: string;
  branch_name: string;
  room_name: string | null;
  teacher_display_name: string | null;
  is_makeup: boolean;
};

type ChangeRow = {
  class_session_id: string;
  original_starts_at: string | Date | null;
  original_ends_at: string | Date | null;
  added_as: string | null;
  room_changed: boolean;
  substitute: boolean;
};

/** The students the account may see now, ordered by name (AC1, AC3). */
export async function portalChildren(tx: Tx, portalAccountId: string): Promise<PortalChild[]> {
  const rows = (await tx.execute(sql`select student_id, full_name from app_portal_children(${portalAccountId}::uuid)`)) as unknown as ChildRow[];
  return rows.map((r) => ({ studentId: r.student_id, fullName: r.full_name }));
}

/** A child's current classes (AC2); empty for a student the account may not see (AC4). */
export async function portalStudentClasses(tx: Tx, portalAccountId: string, studentId: string): Promise<PortalClassView[]> {
  const rows = (await tx.execute(
    sql`select class_id, class_name, course_name, branch_name, room_name, teacher_display_name
          from app_portal_student_classes(${portalAccountId}::uuid, ${studentId}::uuid)`,
  )) as unknown as ClassRow[];
  return rows.map((r) => ({
    classId: r.class_id,
    className: r.class_name,
    courseName: r.course_name,
    branchName: r.branch_name,
    roomName: r.room_name,
    teacherName: r.teacher_display_name,
  }));
}

/** A child's next sessions in time order, cancelled ones included (AC2); at most `limit` (1–50). */
export async function portalStudentSessions(
  tx: Tx,
  portalAccountId: string,
  studentId: string,
  timeZone: string,
  limit = UPCOMING_SESSIONS,
): Promise<PortalSessionView[]> {
  const rows = (await tx.execute(
    sql`select class_session_id, class_name, starts_at, ends_at, status, branch_name, room_name, teacher_display_name, is_makeup
          from app_portal_student_sessions(${portalAccountId}::uuid, ${studentId}::uuid, ${limit}::integer)`,
  )) as unknown as SessionRow[];
  const views = rows.map((r) =>
    toSessionView(
      {
        classSessionId: r.class_session_id,
        className: r.class_name,
        startsAt: new Date(r.starts_at),
        endsAt: new Date(r.ends_at),
        status: r.status,
        branchName: r.branch_name,
        roomName: r.room_name,
        teacherDisplayName: r.teacher_display_name,
        isMakeup: r.is_makeup,
      },
      timeZone,
    ),
  );
  if (!scheduleMessagesEnabled() || views.length === 0) return views;
  // #139 AC4: one call for the listed sessions marks those that differ from the plan.
  const ids = sql.join(views.map((v) => sql`${v.id}::uuid`), sql`, `);
  const changes = (await tx.execute(
    sql`select class_session_id, original_starts_at, original_ends_at, added_as, room_changed, substitute
          from app_portal_session_changes(${portalAccountId}::uuid, ${studentId}::uuid, array[${ids}]::uuid[])`,
  )) as unknown as ChangeRow[];
  const byId = new Map<string, PortalSessionChange>(
    changes.map((c) => [
      c.class_session_id,
      {
        classSessionId: c.class_session_id,
        originalStartsAt: c.original_starts_at ? new Date(c.original_starts_at) : null,
        originalEndsAt: c.original_ends_at ? new Date(c.original_ends_at) : null,
        addedAs: c.added_as,
        roomChanged: c.room_changed,
        substitute: c.substitute,
      },
    ]),
  );
  return views.map((v) => withChange(v, byId.get(v.id), timeZone));
}

/** The center's time zone, from the request's tenant context. */
export async function portalTimeZone(tx: Tx): Promise<string> {
  const rows = (await tx.execute(sql`select time_zone from tenant where id = app_current_tenant_id()`)) as unknown as { time_zone: string }[];
  return rows[0]?.time_zone ?? DEFAULT_TIME_ZONE;
}

/**
 * Everything the portal home shows for one request. `requested` is the raw `?child=` value:
 * it is checked against app_portal_children on every request, so an unlinked student (this
 * center or another) is `not_found` and the page answers 404 (AC4).
 */
export async function loadPortalTimetable(
  tx: Tx,
  account: { portalAccountId: string; kind: "guardian" | "student" },
  requested: string | string[] | undefined,
): Promise<PortalTimetable> {
  const children = await portalChildren(tx, account.portalAccountId);
  const selection = selectChild(children, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  const base = { status: "ok" as const, kind: account.kind, children, showSwitcher: showChildSwitcher(account.kind, children) };
  if (selection.status === "none") return { ...base, child: null, classes: [], sessions: [] };
  const { child } = selection;
  const timeZone = await portalTimeZone(tx);
  const classes = await portalStudentClasses(tx, account.portalAccountId, child.studentId);
  const sessions = await portalStudentSessions(tx, account.portalAccountId, child.studentId, timeZone);
  return { ...base, child, classes, sessions };
}
