import { getTranslations } from "next-intl/server";
import { withTenant, withTenantSnapshotWrite } from "@/db";
import { makeCashExportLabels } from "@/features/finance-reports/cash-labels";
import { parseCashParams } from "@/features/finance-reports/cash-params";
import { buildCashFile } from "@/features/finance-reports/cash-service";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, branchScopeFromSelection, handleStaffRoute } from "@/lib/permissions";
import { readBranchCookie } from "@/lib/permissions/branch-cookie";

// Cash collected, refunds, transfers and pauses as an Excel file (issue #167 AC3). Same filters as the screen,
// in the query string. Owner, branch managers and accountants of their branches; sales, HR and
// teachers get 403 (audited) before anything is read, and a branch that is not the user's is 403
// too. "All branches" means only the user's. Each download writes `finance_report.exported` (with
// `report: cash_collected`) in the transaction that reads the figures. Private, never cached.
export async function GET(request: Request) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const raw = Object.fromEntries(new URL(request.url).searchParams);
    // The role first, so a refusal never depends on the other parameters.
    authorize(session, "read", "finance_reports");
    const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
    const params = parseCashParams(raw, monthOf(todayIn(zone)));
    // A malformed branch is never read as "all my branches" (the file would hold more than asked).
    if (params.branchProblem) return errorResponse("validation.invalid");
    authorize(session, "read", "finance_reports", params.branchId);
    const scope = branchScopeFromSelection(session, await readBranchCookie());
    const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "cashReport" });
    const labels = makeCashExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    // One snapshot for every read of the file (the audit entry is written in it, so not READ ONLY).
    return withTenantSnapshotWrite(session.ctx, async (tx) => {
      const file = await buildCashFile(tx, session.ctx, { branchIds, from: params.from, to: params.to }, labels, audit);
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
