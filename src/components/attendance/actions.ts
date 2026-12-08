"use server";

// Attendance (issue #41): the Server Action of the attendance sheet, used by the teacher's phone
// sheet and by the class detail's session attendance (owner and branch managers). 0007 order:
// requireStaff, then the service (authorize, zod, re-read under RLS, authorize on the session's
// branch, one savepoint, audit). A refusal is `auth.forbidden` with a permission.denied entry.
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { saveAttendance, type AttendanceSaved } from "@/features/attendance/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function saveAttendanceAction(input: unknown): Promise<Result<AttendanceSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => saveAttendance({ tx, request }, session, input));
  });
}
