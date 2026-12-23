"use server";

// Settings → Data export (issue #181): request an export. 0007 order: handleStaffAction →
// requireStaff → audit request → withTenant → service (which authorizes first: owner only; a
// refusal is `auth.forbidden` with a permission.denied audit entry).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { requestDataExport } from "@/features/data-export/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { admitUserRequest } from "@/lib/auth/user-request-limit";
import { fail, type Result } from "@/lib/errors";
import { authorize, handleStaffAction } from "@/lib/permissions";

const PATH = "/staff/settings/data-export";

export async function requestDataExportAction(): Promise<Result<{ exportId: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    // The role first, so a refusal is the audited 403, never the limit's answer.
    authorize(session, "write", "data_export", null, { entity: { type: "data_export" } });
    const requestHeaders = await headers();
    if (!(await admitUserRequest(session.ctx, "data_export", requestHeaders))) return fail("rate_limited");
    const request = auditRequestFromHeaders(requestHeaders);
    const result = await withTenant(session.ctx, (tx) => requestDataExport({ tx, request }, session));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}
