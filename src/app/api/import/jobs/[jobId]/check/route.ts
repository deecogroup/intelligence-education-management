import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { getImportSummary, runImportCheck } from "@/features/import/service";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

// Import wizard step 3 (#27): run the check (POST) or read its summary (GET).
// The check of a 5,000-row file takes a few seconds; it runs in this request.
export function POST(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/check">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    const { jobId } = await params;
    return importJobRoute(request, session, jobId, { mutating: true, limited: true }, async (deps, ctx) => {
      const result = await runImportCheck(deps, ctx, { jobId });
      return result.ok ? Response.json({ summary: result.summary, notSaved: result.notSaved }) : failure(result);
    });
  });
}

export function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/check">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    const { jobId } = await params;
    return importJobRoute(request, session, jobId, { mutating: false }, async (deps, ctx) => {
      const result = await getImportSummary(deps, ctx, { jobId });
      return result.ok ? Response.json({ summary: result.summary, notSaved: result.notSaved }) : failure(result);
    });
  });
}
