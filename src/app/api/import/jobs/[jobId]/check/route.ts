import { failure, importRoute } from "@/features/import/route-support";
import { getImportSummary, runImportCheck } from "@/features/import/service";

// Import wizard step 3 (#27): run the check (POST) or read its summary (GET).
// The check of a 5,000-row file takes a few seconds; it runs in this request.
export async function POST(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/check">) {
  const { jobId } = await params;
  return importRoute(request, jobId, { mutating: true }, async (deps, ctx) => {
    const result = await runImportCheck(deps, ctx, { jobId });
    return result.ok ? Response.json({ summary: result.summary }) : failure(result);
  });
}

export async function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/check">) {
  const { jobId } = await params;
  return importRoute(request, jobId, { mutating: false }, async (deps, ctx) => {
    const result = await getImportSummary(deps, ctx, { jobId });
    return result.ok ? Response.json({ summary: result.summary }) : failure(result);
  });
}
