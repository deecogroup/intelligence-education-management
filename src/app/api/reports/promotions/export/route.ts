import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { parsePromotionParams, parseExportReport } from "@/features/promotion-reports/params";
import { promotionReportsEnabled } from "@/features/promotion-reports/flag";
import { makePromotionExportLabels } from "@/features/promotion-reports/labels";
import { buildPromotionFile } from "@/features/promotion-reports/service";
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

// Discount, referral and promotion usage as an Excel file (issue #166 AC4). Same period and branch filters as the screen,
// in the query string; `report=discounts|referrals|promotions` downloads one report, no `report` the whole file.
// Owner, branch managers and accountants of their branches; sales, HR and teachers get 403 (audited) before anything is
// read, and a branch that is not the user's is 403 too. "All branches" means only the user's. Each download writes
// `finance_report.exported` (with `report: promotion_usage`) in the transaction that reads the figures. Private, never
// cached. Behind FEATURE_PROMOTION_REPORTS (off: not found).
export async function GET(request: Request) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!promotionReportsEnabled()) notFound();
    const raw = Object.fromEntries(new URL(request.url).searchParams);
    // The role first, so a refusal never depends on the other parameters.
    authorize(session, "read", "finance_reports");
    const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
    const params = parsePromotionParams(raw, monthOf(todayIn(zone)));
    // A malformed branch is never read as "all my branches" (the file would hold more than asked).
    if (params.branchProblem) return errorResponse("validation.invalid");
    authorize(session, "read", "finance_reports", params.branchId);
    const scope = branchScopeFromSelection(session, await readBranchCookie());
    const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "promotionReport" });
    const labels = makePromotionExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    return withTenant(session.ctx, async (tx) => {
      const file = await buildPromotionFile(tx, session.ctx, { branchIds, from: params.from, to: params.to }, parseExportReport(raw), labels, audit);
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
