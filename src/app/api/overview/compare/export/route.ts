import { getTranslations } from "next-intl/server";
import { withTenant, withTenantSnapshotWrite } from "@/db";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { compareDefaultBy, parseCompareParams } from "@/features/owner-overview/compare-params";
import { zaloFigureEnabled } from "@/features/owner-overview/flag";
import { buildComparisonFile } from "@/features/owner-overview/compare-service";
import { makeCompareExportLabels } from "@/features/owner-overview/compare-labels";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, authorize, branchScopeFromSelection, handleStaffRoute } from "@/lib/permissions";
import { readBranchCookie } from "@/lib/permissions/branch-cookie";

// Owner branch comparison as an Excel file (issue #160). Same view (branches, courses or levels, #505), month, branch, figure and sort as the screen, in the query
// string. Owner, branch managers and accountants of their branches; sales, HR and teachers get 403 (audited) before anything
// is read, and a branch that is not the user's is 403 too. "All branches" means only the user's. Each download writes
// `finance_report.exported` (`report: owner_comparison`, one per branch) in the transaction that reads the figures.
// Private, never cached.
export async function GET(request: Request) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const raw = Object.fromEntries(new URL(request.url).searchParams);
    // The role first, so a refusal never depends on the other parameters.
    authorize(session, "read", "finance_reports");
    const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
    // Someone with one branch compares courses by default (defaults row 463), as the page does.
    const params = parseCompareParams(raw, monthOf(todayIn(zone)), compareDefaultBy(allowedBranchIdsFor(session, "read", "finance_reports").length), { zaloLinking: zaloFigureEnabled() });
    // A malformed branch is never read as "all my branches" (the file would hold more than asked).
    if (params.branchProblem) return errorResponse("validation.invalid");
    authorize(session, "read", "finance_reports", params.branchId);
    const scope = branchScopeFromSelection(session, await readBranchCookie());
    const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "ownerOverview.compare" });
    const labels = makeCompareExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    // One REPEATABLE READ snapshot for every figure; it writes the audit entries, so the write variant (#603).
    return withTenantSnapshotWrite(session.ctx, async (tx) => {
      const file = await buildComparisonFile(tx, session.ctx, { branchIds, month: params.month, sort: params.sort, dir: params.dir, by: params.by, branchId: params.branchId }, labels, audit);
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
