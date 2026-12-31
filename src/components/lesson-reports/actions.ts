"use server";

// Lesson report (issue #92): the Server Action of the report form, used by the teacher's phone
// screen and by the staff session pages (owner and branch managers correct). 0007 order:
// requireStaff, then the service (authorize, zod, re-read under RLS, authorize on the session's
// branch, lock, version check, one savepoint with the audit entry). A refusal is
// `auth.forbidden` with a permission.denied entry.
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { lessonSummaryEnv } from "@/features/lesson-reports/summary";
import { saveLessonReport, type LessonReportSaved } from "@/features/lesson-reports/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function saveLessonReportAction(input: unknown): Promise<Result<LessonReportSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => saveLessonReport({ tx, request, lessonSummaryOn: lessonSummaryEnv().featureOn }, session, input));
  });
}
