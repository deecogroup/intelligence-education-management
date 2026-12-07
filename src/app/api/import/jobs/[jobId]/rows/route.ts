import { z } from "zod";
import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { listImportRows, ROW_PAGE_MAX } from "@/features/import/service";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

const query = z.strictObject({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(ROW_PAGE_MAX).default(50),
  filter: z.enum(["problems", "all"]).default("problems"),
});

// Checked rows of an import job, by row number (keyset paging: ?after=<rowNumber>).
export function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/rows">) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return new Response(null, { status: 404 });
    const session = await requireStaffRoute();
    const { jobId } = await params;
    return importJobRoute(request, session, jobId, { mutating: false }, async (deps, ctx) => {
      const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!parsed.success) return errorResponse("validation.invalid");
      const { after, limit, filter } = parsed.data;
      const result = await listImportRows(deps, ctx, { jobId, afterRow: after, limit, problemsOnly: filter === "problems" });
      return result.ok ? Response.json({ items: result.items, nextAfter: result.nextAfterRow }) : failure(result);
    });
  });
}
