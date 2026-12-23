import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { parseCashParams } from "@/features/finance-reports/cash-params";
import { makePayCommissionExportLabels } from "@/features/finance-reports/pay-commission-labels";
import { payCommissionBranchIds } from "@/features/finance-reports/pay-commission-params";
import { buildPayCommissionFile, PayCommissionFilterError } from "@/features/finance-reports/pay-commission-service";
import { monthOf } from "@/features/finance-reports/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import { authorize, branchScopeFromSelection, handleStaffRoute } from "@/lib/permissions";
import { readBranchCookie } from "@/lib/permissions/branch-cookie";

// Pay and commission as an Excel file (issue #170 AC4). Same filters as the screen, in the query
// string. One sheet per section the user may see: "Lương giáo viên" always, "Hoa hồng" only for
// roles that may read commission (HR's file has the pay sheet only). Sales and teachers get 403
// (audited) before anything is read; a branch that is not the user's is 403 too. "All branches"
// means only the user's. Each download writes pay_report.exported (and commission_report.exported)
// per branch in the transaction that reads the figures. Private, never cached.
export async function GET(request: Request) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const raw = Object.fromEntries(new URL(request.url).searchParams);
    // The role first, so a refusal never depends on the other parameters.
    authorize(session, "read", "pay_report");
    const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
    const params = parseCashParams(raw, monthOf(todayIn(zone)));
    // A malformed branch is never read as "all my branches" (the file would hold more than asked).
    if (params.branchProblem) return errorResponse("validation.invalid");
    authorize(session, "read", "pay_report", params.branchId);
    const scope = branchScopeFromSelection(session, await readBranchCookie());
    const branchIds = payCommissionBranchIds(session, params.branchId, scope.branchIds);
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "payCommissionReport" });
    const labels = makePayCommissionExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    try {
      return await withTenant(session.ctx, async (tx) => {
        const file = await buildPayCommissionFile(tx, session.ctx, { branchIds, from: params.from, to: params.to }, labels, audit);
        return new Response(Buffer.from(file.bytes), {
          headers: {
            "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "content-disposition": `attachment; filename="${file.fileName}"`,
            "cache-control": "private, no-store",
          },
        });
      });
    } catch (e) {
      if (e instanceof PayCommissionFilterError) return errorResponse("validation.invalid");
      throw e;
    }
  });
  return noStore(answer);
}

/** Every answer of this route, refusals included, is private and uncached. */
function noStore(res: Response): Response {
  if (!res.headers.has("cache-control")) res.headers.set("cache-control", "private, no-store");
  return res;
}
