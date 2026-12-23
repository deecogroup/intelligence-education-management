import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { makeLedgerExportLabels } from "@/features/tuition-ledger/labels";
import { ledgerFilter, parseLedgerParams } from "@/features/tuition-ledger/params";
import { buildLedgerExportFile, ledgerBranchIds } from "@/features/tuition-ledger/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { authorize, branchScopeFromSelection, handleStaffRoute } from "@/lib/permissions";
import { readBranchCookie } from "@/lib/permissions/branch-cookie";

// Tuition ledger as an Excel file (issue #89 AC4, AC5, AC6). Same filters as the screen, in the
// query string. Owner, branch managers, accountants and sales of their branches; HR and teachers
// get 403 (audited) before anything is read, and a branch that is not the user's is 403 too.
// "All branches" means only the user's. Each download writes `ledger.exported` in the same
// transaction that reads the rows. Tuition figures: private, never cached.
export async function GET(request: Request) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    const params = parseLedgerParams(Object.fromEntries(new URL(request.url).searchParams));
    // A malformed branch is never read as "all my branches" (the file would hold more than asked).
    if (params.branchProblem) return errorResponse("validation.invalid");
    authorize(session, "read", "tuition", params.branchId);
    if (params.dateProblem) return errorResponse("validation.invalid");
    const scope = branchScopeFromSelection(session, await readBranchCookie());
    const filter = ledgerFilter(params, ledgerBranchIds(session, params.branchId, scope.branchIds));
    const limited = await limitUserRequest(request, session.ctx, "report_download");
    if (limited) return limited;
    const t = await getTranslations({
      locale: "vi",
      namespace: "tuitionLedger",
    });
    const labels = makeLedgerExportLabels((k, v) => t(k as never, v as never));
    const audit = auditRequestFromHeaders(request.headers);
    return withTenant(session.ctx, async (tx) => {
      const file = await buildLedgerExportFile(tx, session.ctx.tenantId, filter, labels, audit);
      return new Response(Buffer.from(file.bytes), {
        headers: {
          "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "content-disposition": `attachment; filename="${file.fileName}"`,
          "cache-control": "private, no-store",
        },
      });
    });
  });
  return noStore(answer);
}

/** Every answer of this route, refusals included, is private and uncached. */
function noStore(res: Response): Response {
  if (!res.headers.has("cache-control")) res.headers.set("cache-control", "private, no-store");
  return res;
}
