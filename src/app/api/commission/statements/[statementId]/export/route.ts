import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { authorizeStatementRole } from "@/features/commission-statements/access";
import { makeStatementExportLabels } from "@/features/commission-statements/labels";
import { exportCommissionStatement } from "@/features/commission-statements/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

// One commission statement as Excel or PDF (issue #153 AC2). Owner, branch managers and accountants of the
// statement's branch, and sales for their own approved statements. HR and teachers get 403 (audited) before
// anything is looked up; a statement that is missing, of another center or branch, or a sales user's draft
// (or someone else's) is 404. Each download writes `commission_statement.exported` in the transaction that
// reads the statement, before the bytes are returned. Money record: private, never cached.
export async function GET(request: Request, { params }: RouteContext<"/api/commission/statements/[statementId]/export">) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const { statementId } = await params;
    const format = new URL(request.url).searchParams.get("format") ?? "";
    // Before the counter, so a refused role is always 403 and audited; the service checks again.
    authorizeStatementRole(session.ctx);
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "commissionStatements" });
    const labels = makeStatementExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    return withTenant(session.ctx, async (tx) => {
      const result = await exportCommissionStatement({ tx, request: audit }, session.ctx, { statementId, format }, labels);
      // A hidden or missing statement is the plain `not_found` of ADR 0007, whatever the reason.
      if (!result.ok) return result.error.code === "commission_statement.not_found" ? errorResponse("not_found") : errorResponse(result.error.code);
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
