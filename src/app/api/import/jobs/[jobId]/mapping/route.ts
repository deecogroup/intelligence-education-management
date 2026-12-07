import { z } from "zod";
import { withTenant } from "@/db";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { saveImportMapping } from "@/features/import/service";
import { isSameOriginRequest, requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { authorize, handleStaffRoute } from "@/lib/permissions";

const ERRORS = { 404: "notFound", 409: "conflict" } as const;

const bodySchema = z.strictObject({ mapping: z.array(z.unknown()).max(500) });

// Import wizard step 2: save the column mapping (JSON: { mapping: (field | null)[] }).
// The branch is the stored job's; saveImportMapping() checks role × branch (403, audited).
// A job hidden by row-level security (other branch or center) answers 404, never 403.
export function PUT(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/mapping">) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return new Response(null, { status: 404 });
    const session = await requireStaffRoute();
    // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
    if (!isSameOriginRequest(request.headers)) return errorResponse("auth.forbidden");
    authorize(session, "write", "import", undefined, { entity: { type: "import_job" } });

    const jobId = z.uuid().safeParse((await params).jobId);
    if (!jobId.success) return Response.json({ error: "notFound" }, { status: 404 });
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "badRequest" }, { status: 400 });
    }
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) return Response.json({ error: "badRequest" }, { status: 400 });

    const ctx = session.ctx;
    const result = await withTenant(ctx, (tx) =>
      saveImportMapping(importDeps(tx, request.headers), ctx, { jobId: jobId.data, mapping: parsed.data.mapping }),
    );
    if (result.ok) return Response.json({ ok: true });
    if (result.status === 422) return Response.json({ error: "invalidMapping", problem: result.problem }, { status: 422 });
    return Response.json({ error: ERRORS[result.status] }, { status: result.status });
  });
}
