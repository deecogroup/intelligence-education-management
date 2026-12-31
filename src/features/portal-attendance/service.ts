// Portal attendance (issue #133): a child's past sessions with their attendance status, and the
// child's make-up credits. Runs as the anonymous actor of the center with the signed-in portal
// account id (ADR 0010), only through the definers of migration 0085 (architecture.md
// "Migrated: portal attendance and make-up credits"): app_portal_student_attendance and
// app_portal_student_makeup_credits. They answer for the account's eligible students only, so
// another family's child or an unknown id is not_found (AC4: 404, no hint). Read only.
//
// What a family sees: the status, session marks, the lesson report's note to the class. Never the
// attendance mark's note, a credit's exception reason, staff names or money.
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { portalChildren, portalTimeZone } from "@/features/portal-timetable/service";
import { selectChild, showChildSwitcher, type PortalChild } from "@/features/portal-timetable/selection";
import {
  toAttendanceItem,
  toCredit,
  type AttendanceRow,
  type CreditRow,
  type PortalAttendanceCursor,
  type PortalAttendanceItem,
  type PortalMakeupCredit,
} from "./format";

export { cursorParam, parseCursor, type PortalAttendanceCursor, type PortalAttendanceItem, type PortalMakeupCredit } from "./format";

/** Sessions per page of the list. */
export const ATTENDANCE_PAGE = 20;

type Account = { portalAccountId: string; kind: "guardian" | "student" };

export type PortalAttendance =
  | { status: "not_found" }
  | {
      status: "ok";
      kind: "guardian" | "student";
      children: PortalChild[];
      showSwitcher: boolean;
      /** Null when the account sees no student right now. */
      child: PortalChild | null;
      items: PortalAttendanceItem[];
      next: PortalAttendanceCursor | null;
      /** First page only; null on later pages. */
      credits: PortalMakeupCredit[] | null;
    };

/** The child's make-up credits (migration 0085); also the portal home's count (#176). */
export async function portalMakeupCredits(tx: Tx, portalAccountId: string, studentId: string, timeZone: string): Promise<PortalMakeupCredit[]> {
  const creditRows = (await tx.execute(sql`
    select credit_id, status, course_name, missed_class_name, missed_on, valid_until,
           scheduled_class_name, scheduled_starts_at, scheduled_ends_at, scheduled_on,
           scheduled_branch_name, scheduled_room_name
      from app_portal_student_makeup_credits(${portalAccountId}::uuid, ${studentId}::uuid)`)) as unknown as CreditRow[];
  return creditRows.map((r) => toCredit(r, timeZone));
}

export async function loadPortalAttendance(
  tx: Tx,
  account: Account,
  requested: string | string[] | undefined,
  cursor: PortalAttendanceCursor | null = null,
): Promise<PortalAttendance> {
  const children = await portalChildren(tx, account.portalAccountId);
  const selection = selectChild(children, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  const base = {
    status: "ok" as const,
    kind: account.kind,
    children,
    showSwitcher: showChildSwitcher(account.kind, children),
  };
  if (selection.status === "none") return { ...base, child: null, items: [], next: null, credits: null };
  const { child } = selection;
  const timeZone = await portalTimeZone(tx);
  const rows = (await tx.execute(sql`
    select class_session_id, class_name, starts_at, ends_at, session_day, session_status,
           attendance_status, is_makeup, has_report, teacher_note, ai_assisted
      from app_portal_student_attendance(${account.portalAccountId}::uuid, ${child.studentId}::uuid,
             ${cursor?.startsAt ?? null}::timestamptz, ${cursor?.sessionId ?? null}::uuid,
             ${ATTENDANCE_PAGE + 1}::integer)`)) as unknown as AttendanceRow[];
  const page = rows.slice(0, ATTENDANCE_PAGE);
  const last = page[page.length - 1];
  let credits: PortalMakeupCredit[] | null = null;
  if (!cursor) {
    credits = await portalMakeupCredits(tx, account.portalAccountId, child.studentId, timeZone);
  }
  return {
    ...base,
    child,
    items: page.map((r) => toAttendanceItem(r, child.studentId, timeZone)),
    next:
      rows.length > ATTENDANCE_PAGE && last
        ? { startsAt: new Date(last.starts_at).toISOString(), sessionId: last.class_session_id }
        : null,
    credits,
  };
}
