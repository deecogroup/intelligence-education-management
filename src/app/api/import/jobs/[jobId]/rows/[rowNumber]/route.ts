import { z } from "zod";
import { importCorrectionsSchema } from "@/features/import/corrections";
import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { chooseRowAction } from "@/features/import/service";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

const body = z.strictObject({
  action: z.enum(["create", "fill", "skip", "link"]),
  // Teacher files (#177): the teacher a "link" row names; the server checks it against the row's own candidates.
  teacherId: z.uuid().optional(),
  corrections: importCorrectionsSchema.optional(),
});

// Chooses what happens to one row at commit (JSON: { action: "create" | "fill" | "skip" | "link", teacherId?, corrections? }).
export function PUT(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/rows/[rowNumber]">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    const { jobId, rowNumber } = await params;
    return importJobRoute(request, session, jobId, { mutating: true }, async (deps, ctx) => {
      const row = z.coerce.number().int().positive().safeParse(rowNumber);
      const input = body.safeParse(await request.json().catch(() => null));
      if (!row.success) return errorResponse("not_found");
      if (!input.success) return errorResponse("validation.invalid");
      const result = await chooseRowAction(deps, ctx, { jobId, rowNumber: row.data, ...input.data });
      return result.ok ? Response.json({ summary: result.summary }) : failure(result);
    });
  });
}
