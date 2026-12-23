import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { authorizePayroll } from "@/features/payroll/access";
import { exportPayStatementPdf } from "@/features/payroll/export-service";
import { makePayrollExportLabels } from "@/features/payroll/labels";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

// One teacher's statement for a period as PDF (issue #143 AC4): the parts of the branches the caller reads. Teachers
// and sales get 403 (audited) before anything is looked up; a statement that is missing, of another center or
// branch is 404. Each download writes `pay_statement.exported` (one entry per part in the file). Never cached.
export async function GET(request: Request, { params }: RouteContext<"/api/payroll/periods/[periodId]/teachers/[teacherId]/pdf">) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const { periodId, teacherId } = await params;
    // Before the counter, so a refused role is always 403 and audited; the service checks again.
    authorizePayroll(session.ctx, "read");
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({ locale: "vi", namespace: "payroll.export" });
    const labels = makePayrollExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    return withTenant(session.ctx, async (tx) => {
      const result = await exportPayStatementPdf({ tx, request: audit }, session.ctx, { periodId, teacherId }, labels);
      // A hidden or missing period, statement or id is the plain `not_found` of ADR 0007, whatever the reason.
      if (!result.ok) {
        const hidden = result.error.code === "pay_statement.not_found" || result.error.code === "payroll.period_not_found" || result.error.code === "validation.invalid";
        return hidden ? errorResponse("not_found") : errorResponse(result.error.code);
      }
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
