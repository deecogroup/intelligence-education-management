import { eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { branch } from "@/db";
import { describeProblem } from "@/features/import/problem-text";
import { failure, importJobRoute } from "@/features/import/route-support";
import { importWizardEnabled } from "@/features/import/runtime";
import { errorFileRows, importCustomFields } from "@/features/import/service";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";
import { writeXlsx } from "@/lib/xlsx/write";

// Error file (#27 AC8): the original columns of every error and warning row, with the row
// number in the original file and a "Vấn đề" column. Holds personal data: private, no cache,
// audited as an export (import.error_file_downloaded).
export function GET(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/error-file">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    if (!importWizardEnabled()) return errorResponse("not_found");
    const { jobId } = await params;
    return importJobRoute(request, session, jobId, { mutating: false, limited: true }, async (deps, ctx, tx) => {
      const result = await errorFileRows(deps, ctx, { jobId });
      if (!result.ok) return failure(result);
      const t = await getTranslations({ locale: "vi", namespace: "import" });
      const names = new Map(
        (await tx.select({ id: branch.id, name: branch.name }).from(branch).where(eq(branch.tenantId, ctx.tenantId))).map(
          (b) => [b.id, b.name],
        ),
      );
      // Labels of the center's own fields (#172) for the problems that name one; empty while the feature is off.
      const labels = new Map((await importCustomFields(deps, "students")).map((f) => [f.key, f.label]));
      const text = (p: Parameters<typeof describeProblem>[1]) =>
        describeProblem((k, v) => t(k as never, v as never), p, (id) => names.get(id) ?? "—", result.kind, (key) => labels.get(key) ?? null);
      const bytes = writeXlsx([
        {
          name: t("check.errorFile.sheet"),
          rows: [
            [t("check.errorFile.row"), ...result.headers, t("check.errorFile.problem")],
            ...result.rows.map((r) => [...r.cells, r.problems.map(text).join("\n")]),
          ],
        },
      ]);
      return new Response(Buffer.from(bytes), {
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          // The download name holds ids only, never the uploaded file's name.
          "content-disposition": `attachment; filename="loi-nhap-${jobId.slice(0, 8)}.xlsx"`,
          "cache-control": "private, no-store",
        },
      });
    });
  });
}
