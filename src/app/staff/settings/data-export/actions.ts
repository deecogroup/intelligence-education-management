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
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

const PATH = "/staff/settings/data-export";

export async function requestDataExportAction(): Promise<Result<{ exportId: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => requestDataExport({ tx, request }, session));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}
