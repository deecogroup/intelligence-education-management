import { z } from "zod";
import { errorResponse, failure, importRoute } from "@/features/import/route-support";
import { chooseRowAction } from "@/features/import/service";

const body = z.strictObject({ action: z.enum(["create", "fill", "skip"]) });

// Chooses what happens to one row at commit (JSON: { action: "create" | "fill" | "skip" }).
export async function PUT(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/rows/[rowNumber]">) {
  const { jobId, rowNumber } = await params;
  return importRoute(request, jobId, { mutating: true }, async (deps, ctx) => {
    const row = z.coerce.number().int().positive().safeParse(rowNumber);
    const input = body.safeParse(await request.json().catch(() => null));
    if (!row.success) return errorResponse(404);
    if (!input.success) return errorResponse(400);
    const result = await chooseRowAction(deps, ctx, { jobId, rowNumber: row.data, action: input.data.action });
    return result.ok ? Response.json({ summary: result.summary }) : failure(result);
  });
}
