import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { authorizeStatementMonthExport } from "@/features/commission-statements/access";
import { makeStatementExportLabels } from "@/features/commission-statements/labels";
import { exportCommissionMonth } from "@/features/commission-statements/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

// A month of one branch's commission statements as Excel (issue #153 AC2). Owner, branch managers and
// accountants of the branch; sales, HR and teachers get 403 (audited) and so does a branch that is not the
// user's. Drafts are included and marked. Each download writes `commission_statement.exported` in the
// transaction that reads the figures. Private, never cached.
export async function GET(request: Request) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const query = new URL(request.url).searchParams;
    const raw = { month: query.get("month") ?? "", branchId: query.get("branchId") ?? "" };
    // Before the counter, so a refused role is always 403 and audited; the service checks again.
    authorizeStatementMonthExport(session.ctx, raw.branchId);
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "commissionStatements" });
    const labels = makeStatementExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    return withTenant(session.ctx, async (tx) => {
      const result = await exportCommissionMonth({ tx, request: audit }, session.ctx, raw, labels);
      if (!result.ok) return errorResponse(result.error.code);
      const file = result.data;
      return new Response(Buffer.from(file.bytes), {
        headers: {
          "content-type": file.contentType,
          "content-disposition": `attachment; filename="${file.filename}"`,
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
