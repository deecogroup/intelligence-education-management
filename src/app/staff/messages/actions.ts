"use server";

// Message log (issue #131): the one Server Action, the retry by hand of a failed message. 0007
// order: requireStaff first, then the service (authorize on the re-read row, one withTenant
// transaction, audit, job). A refusal is `auth.forbidden` with a permission.denied audit entry.
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { retryMessage } from "@/features/message-log/service";
import type { RetryRefusal } from "@/features/message-log/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { AppError } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

const input = z.object({ id: z.uuid() });

export type RetryActionResult = { ok: true } | { ok: false; reason: RetryRefusal } | { ok: false; error: AppError };

/** A success, or a refusal other than "not found" (stale screen): the screen has a message to refresh. */
function screenStillExists(result: RetryActionResult): boolean {
  return result.ok || (!("error" in result) && result.reason !== "not_found");
}

/** Retries a failed message once (owner and branch managers of its branch). */
export async function retryMessageAction(raw: unknown): Promise<RetryActionResult> {
  return handleStaffAction(async (): Promise<RetryActionResult> => {
    const session = await requireStaff();
    const parsed = input.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: "not_found" };
    const request = auditRequestFromHeaders(await headers());
    const result = await retryMessage(session, parsed.data.id, undefined, { request });
    // The revalidation refreshes the open screen in this same round trip (no router.refresh() needed on
    // the client). A refusal other than "not found" means the screen is stale (already retried), so it
    // refreshes too. That render happens inside this action request and is not a view (issue #314).
    if (screenStillExists(result)) {
      revalidatePath("/staff/messages");
      revalidatePath(`/staff/messages/${parsed.data.id}`);
    }
    return result;
  });
}
