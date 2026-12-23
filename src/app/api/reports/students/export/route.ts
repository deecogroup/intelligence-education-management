import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { monthOf, parseStudentReportParams } from "@/features/student-reports/params";
import { makeStudentReportExportLabels } from "@/features/student-reports/labels";
import { buildStudentReportFile, studentReportBranchIds } from "@/features/student-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, branchScopeFromSelection, handleStaffRoute } from "@/lib/permissions";
import { readBranchCookie } from "@/lib/permissions/branch-cookie";

// Students report as an Excel file (issue #169 AC3). Same filters as the screen, in the query string.
// Owner, branch managers, accountants and sales of their branches (the report holds no money);
// HR and teachers get 403 (audited) before anything is read, and a branch that is not the user's is
// 403 too. "All branches" means only the user's. Each download writes `student_report.exported`
// (one per branch) in the transaction that reads the data. Private, never cached.
export async function GET(request: Request) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const raw = Object.fromEntries(new URL(request.url).searchParams);
    // The role first, so a refusal never depends on the other parameters.
    authorize(session, "read", "student_reports");
    const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
    const params = parseStudentReportParams(raw, monthOf(todayIn(zone)));
    // A malformed branch is never read as "all my branches" (the file would hold more than asked).
    if (params.branchProblem) return errorResponse("validation.invalid");
    authorize(session, "read", "student_reports", params.branchId);
    const scope = branchScopeFromSelection(session, await readBranchCookie());
    const branchIds = studentReportBranchIds(session, params.branchId, scope.branchIds);
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "studentReport" });
    const labels = makeStudentReportExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    return withTenant(session.ctx, async (tx) => {
      const file = await buildStudentReportFile(tx, session.ctx, { branchIds, from: params.from, to: params.to }, labels, audit);
      return new Response(Buffer.from(file.bytes), {
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${file.fileName}"`,
          "cache-control": "private, no-store",
        },
      });
    });
  });
  return noStore(answer);
}

/** Every answer of this route, refusals included, is private and uncached. */
function noStore(res: Response): Response {
  if (!res.headers.has("cache-control")) res.headers.set("cache-control", "private, no-store");
  return res;
}
