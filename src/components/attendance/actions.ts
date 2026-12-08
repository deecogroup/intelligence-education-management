"use server";

// Attendance (issue #41): the Server Action of the attendance sheet, used by the teacher's phone
// sheet and by the class detail's session attendance (owner and branch managers). 0007 order:
// requireStaff, then the service (authorize, zod, re-read under RLS, authorize on the session's
// branch, one savepoint, audit). A refusal is `auth.forbidden` with a permission.denied entry.
import { headers } from "next/headers";
import { z } from "zod";
import { withTenant } from "@/db";
import { getAttendanceSheet, saveAttendance, type AttendanceSaved, type AttendanceSheet } from "@/features/attendance/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, ok, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function saveAttendanceAction(input: unknown): Promise<Result<AttendanceSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => saveAttendance({ tx, request }, session, input));
  });
}

/**
 * The sheet as stored now, for the screen to catch up after a save was refused because the
 * marks or the roster changed meanwhile (conflict.stale, attendance.roster_changed): the screen
 * keeps the user's changes and takes the new versions. Same read rules as the page.
 */
export async function reloadAttendanceAction(sessionId: unknown): Promise<Result<AttendanceSheet>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const id = z.uuid().safeParse(sessionId);
    if (!id.success) return fail("validation.invalid");
    const sheet = await withTenant(session.ctx, (tx) => getAttendanceSheet(tx, session, id.data.toLowerCase()));
    return sheet ? ok(sheet) : fail("not_found");
  });
}
