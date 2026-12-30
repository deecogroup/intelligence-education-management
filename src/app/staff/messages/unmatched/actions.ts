"use server";

// "Đã xử lý" on an unmatched incoming message (issue #135). requireStaff first, then the service
// (owner only, one withTenant transaction, audit). A refusal is `auth.forbidden` and audited.
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { withTenant } from "@/db";
import { dismissUnmatchedMessage } from "@/features/unmatched-messages/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function dismissUnmatchedMessageAction(raw: unknown): Promise<Result<{ done: boolean }>> {
  return handleStaffAction(async (): Promise<Result<{ done: boolean }>> => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => dismissUnmatchedMessage({ tx, request }, session.ctx, raw));
    // Also when nothing changed: the screen was stale.
    if (result.ok) revalidatePath("/staff/messages/unmatched");
    return result;
  });
}
