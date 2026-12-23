import { z } from "zod";
import { withTenant } from "@/db";
import { claimDownload, exportFileName } from "@/features/data-export/download";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaffRoute } from "@/lib/auth";
import { limitUserRequest } from "@/lib/auth/user-request-limit";
import { errorResponse } from "@/lib/errors";
import { authorize, handleStaffRoute } from "@/lib/permissions";
import { fileStorage } from "@/lib/storage";
import { tenantToday } from "@/lib/tenancy/today";

// Download of the owner's data export (issue #181, ADR 0018 §5). The signed-in owner only: every other
// role gets 403 (audited) before anything is looked up; another center's export, a missing one or an
// id that is not a UUID is 404; an export that is not ready, or past its 24 hours, is 409. Each
// download writes `data_export.downloaded` in the same transaction that reads the row. The ZIP holds
// every child's and parent's data: private, never cached.
export async function GET(request: Request, { params }: RouteContext<"/api/data-exports/[exportId]/download">) {
  const answer = await handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    authorize(session, "read", "data_export", null, { entity: { type: "data_export" } });
    const { exportId } = await params;
    if (!z.uuid().safeParse(exportId).success) return errorResponse("not_found");
    const limited = await limitUserRequest(request, session.ctx, "data_export");
    if (limited) return limited;
    const audit = auditRequestFromHeaders(request.headers);
    const { target, today } = await withTenant(session.ctx, async (tx) => ({
      target: await claimDownload(tx, session.ctx.tenantId, exportId.toLowerCase(), audit),
      today: (await tenantToday({ tx }, session.ctx.tenantId)).today,
    }));
    if (target.kind === "not_found") return errorResponse("not_found");
    if (target.kind === "not_ready") return errorResponse("data_export.not_ready");
    if (target.kind === "expired") return errorResponse("data_export.expired");
    const stored = await fileStorage().get(session.ctx.tenantId, target.storageKey);
    if (!stored) return errorResponse("not_found");
    return new Response(Buffer.from(stored.bytes), {
      headers: {
        "content-type": "application/zip",
        "content-length": String(stored.bytes.length),
        "content-disposition": `attachment; filename="${exportFileName(request.headers.get("host"), today)}"`,
      },
    });
  });
  // Every answer of this route, refusals included, is uncached.
  answer.headers.set("cache-control", "no-store");
  return answer;
}
