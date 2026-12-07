import { z } from "zod";
import { errorResponse, failure, importRoute } from "@/features/import/route-support";
import { listImportRows, ROW_PAGE_MAX } from "@/features/import/service";

const query = z.strictObject({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(ROW_PAGE_MAX).default(50),
  filter: z.enum(["problems", "all"]).default("problems"),
});

// Checked rows of an import job, by row number (keyset paging: ?after=<rowNumber>).
export async function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/rows">) {
  const { jobId } = await params;
  return importRoute(request, jobId, { mutating: false }, async (deps, ctx) => {
    const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return errorResponse(400);
    const { after, limit, filter } = parsed.data;
    const result = await listImportRows(deps, ctx, { jobId, afterRow: after, limit, problemsOnly: filter === "problems" });
    return result.ok ? Response.json({ items: result.items, nextAfter: result.nextAfterRow }) : failure(result);
  });
}
