import { z } from "zod";
import { getImportResult } from "@/features/import/commit";
import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

const query = z.strictObject({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// Import wizard step 5 (#28): what the commit did, and the rows with their students.
export function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/result">) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return new Response(null, { status: 404 });
    const session = await requireStaffRoute();
    const { jobId } = await params;
    return importJobRoute(request, session, jobId, { mutating: false }, async (deps, ctx) => {
      const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!parsed.success) return errorResponse("validation.invalid");
      const result = await getImportResult(deps, ctx, { jobId, afterRow: parsed.data.after, limit: parsed.data.limit });
      return result.ok
        ? Response.json({ counts: result.counts, items: result.items, nextAfter: result.nextAfterRow })
        : failure(result);
    });
  });
}
