import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { previewUndo, UndoConflict, undoImport } from "@/features/import/undo";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute, isForbiddenError } from "@/lib/permissions";

// Import undo (#31): GET says whether the job can be undone now and lists the records that block
// it (used since the commit); POST undoes the whole job in one transaction, all or nothing.
// Owner, branch manager and sales of the job's branch; others 403 (audited), hidden jobs 404.

export function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/undo">) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return errorResponse("not_found");
    const session = await requireStaffRoute();
    const { jobId } = await params;
    // The used-records check locks rows, so it needs the write role even to look.
    return importJobRoute(request, session, jobId, { mutating: false, write: true }, async (deps, ctx) => {
      const result = await previewUndo(deps, ctx, { jobId });
      return result.ok ? Response.json({ status: result.status, kind: result.kind, used: result.used }) : failure(result);
    });
  });
}

export function POST(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/undo">) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return errorResponse("not_found");
    const session = await requireStaffRoute();
    const { jobId } = await params;
    try {
      return await importJobRoute(request, session, jobId, { mutating: true }, async (deps, ctx) => {
        const result = await undoImport(deps, ctx, { jobId });
        if (result.ok) return Response.json({ counts: result.counts });
        if (result.status === 409 && result.reason === "undoBlocked") {
          return errorResponse("import.undo_blocked", { meta: { count: result.used.length } });
        }
        return failure(result);
      });
    } catch (e) {
      if (isForbiddenError(e)) throw e;
      // Something changed under the undo (rolled back, nothing removed): look again.
      if (e instanceof UndoConflict) return errorResponse("import.undo_changed");
      throw e;
    }
  });
}
