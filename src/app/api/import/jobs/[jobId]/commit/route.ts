import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { CommitConflict, commitImport, markImportFailed } from "@/features/import/commit";
import { errorResponse, failure, importJobRoute } from "@/features/import/route-support";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { requireStaffRoute } from "@/lib/auth";
import { handleStaffRoute, isForbiddenError } from "@/lib/permissions";

// Import wizard step 4 (#28): save a checked job's students, parents and sibling links. One
// transaction, all or nothing (AC5): a failed write rolls everything back, and the job is then
// marked failed in a transaction of its own so staff see what happened.
export function POST(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/commit">) {
  return handleStaffRoute(request, async () => {
    if (!importWizardEnabled()) return new Response(null, { status: 404 });
    const session = await requireStaffRoute();
    const { jobId } = await params;
    const t = await getTranslations({ locale: "vi", namespace: "import" });
    const labels = { guardianFallbackName: (name: string) => t("commit.guardianFallbackName", { name }) };
    try {
      return await importJobRoute(request, session, jobId, { mutating: true }, async (deps, ctx) => {
        const result = await commitImport(deps, ctx, { jobId }, labels);
        return result.ok ? Response.json({ counts: result.counts }) : failure(result);
      });
    } catch (e) {
      if (isForbiddenError(e)) throw e;
      // A record changed under the commit (rolled back): check again, nothing to mark.
      if (e instanceof CommitConflict) return errorResponse(409, { reason: "checkChanged" });
      console.error("import commit failed; nothing was saved", e instanceof Error ? e.name : "unknown");
      await withTenant(session.ctx, (tx) => markImportFailed(importDeps(tx, request.headers), session.ctx, { jobId }));
      return Response.json({ error: "internal", reason: "commitFailed" }, { status: 500 });
    }
  });
}
