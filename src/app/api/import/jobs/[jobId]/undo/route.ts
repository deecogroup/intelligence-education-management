import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { previewUndo, UndoConflict, undoImport } from "@/features/import/undo";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute, isForbiddenError } from "@/lib/permissions";

// Import undo (#31): GET says whether the job can be undone now and lists the records that block
// it (used since the commit); POST undoes the whole job in one transaction, all or nothing.
// Who may: the roles that may import the job's kind at its branch (ADR 0022 section 9): owner and branch
// manager for every kind (payments: payments.record_roles too); sales for student, enrolment, syllabus and class files; HR for teacher files
// only; the accountant for payment files. Any other role gets 403 (audited); a job of a kind the role may not use is hidden: 404.

export function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/undo">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    const { jobId } = await params;
    // The used-records check locks rows, so it needs the write role even to look.
    return importJobRoute(request, session, jobId, { mutating: false, write: true, limited: true }, async (deps, ctx) => {
      const result = await previewUndo(deps, ctx, { jobId });
      return result.ok ? Response.json({ status: result.status, kind: result.kind, used: result.used }) : failure(result);
    });
  });
}

export function POST(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/undo">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    const { jobId } = await params;
    try {
      return await importJobRoute(request, session, jobId, { mutating: true, limited: true }, async (deps, ctx) => {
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
      // A foreign key refused a delete: an imported lesson (#91), teacher, room or class (#177) was used
      // meanwhile (rolled back). Looking again shows it as used. The constraint name only, no values.
      const refusedBy = foreignKeyName(e);
      if (refusedBy !== null) {
        console.warn("import undo refused by a foreign key; staff look again", refusedBy);
        return errorResponse("import.undo_changed");
      }
      throw e;
    }
  });
}

function foreignKeyName(e: unknown): string | null {
  const err = e as { code?: unknown; constraint_name?: unknown; cause?: { code?: unknown; constraint_name?: unknown } } | null;
  const code = err?.cause?.code ?? err?.code;
  const name = err?.cause?.constraint_name ?? err?.constraint_name;
  return code === "23503" ? String(name ?? "") : null;
}
