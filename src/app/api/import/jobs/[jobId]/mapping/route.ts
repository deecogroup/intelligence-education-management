import { z } from "zod";
import { withTenant } from "@/db";
import { failure, mappingErrorResponse } from "@/features/import/route-support";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { saveImportMapping } from "@/features/import/service";
import { isSameOriginRequest, requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";
import { authorizeImportAnywhere } from "@/features/import/rights";

const bodySchema = z.strictObject({ mapping: z.array(z.unknown()).max(500) });

// Import wizard step 2: save the column mapping (JSON: { mapping: (field | null)[] }).
// The branch is the stored job's; saveImportMapping() checks role × branch (403, audited).
// A job hidden by row-level security (other branch or center) answers 404, never 403.
export function PUT(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/mapping">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
    // Not audited on purpose (see isSameOriginRequest()).
    if (!isSameOriginRequest(request.headers)) return errorResponse("auth.forbidden");
    authorizeImportAnywhere(session, "write", { type: "import_job" });

    const jobId = z.uuid().safeParse((await params).jobId);
    if (!jobId.success) return errorResponse("not_found");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse("validation.invalid");
    }
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) return errorResponse("validation.invalid");

    const ctx = session.ctx;
    const result = await withTenant(ctx, (tx) =>
      saveImportMapping(importDeps(tx, request.headers), ctx, { jobId: jobId.data, mapping: parsed.data.mapping }),
    );
    if (result.ok) return Response.json({ ok: true });
    if (result.status === 422) return mappingErrorResponse(result.problem);
    return failure(result);
  });
}
