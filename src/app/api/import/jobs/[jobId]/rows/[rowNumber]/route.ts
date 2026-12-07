import { z } from "zod";
import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { chooseRowAction } from "@/features/import/service";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

const body = z.strictObject({ action: z.enum(["create", "fill", "skip"]) });

// Chooses what happens to one row at commit (JSON: { action: "create" | "fill" | "skip" }).
export function PUT(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/rows/[rowNumber]">) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return new Response(null, { status: 404 });
    const session = await requireStaffRoute();
    const { jobId, rowNumber } = await params;
    return importJobRoute(request, session, jobId, { mutating: true }, async (deps, ctx) => {
      const row = z.coerce.number().int().positive().safeParse(rowNumber);
      const input = body.safeParse(await request.json().catch(() => null));
      if (!row.success) return errorResponse("not_found");
      if (!input.success) return errorResponse("validation.invalid");
      const result = await chooseRowAction(deps, ctx, { jobId, rowNumber: row.data, action: input.data.action });
      return result.ok ? Response.json({ summary: result.summary }) : failure(result);
    });
  });
}
