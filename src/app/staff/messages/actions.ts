"use server";

// Message log (issue #131): the one Server Action, the retry by hand of a failed message. 0007
// order: requireStaff first, then the service (authorize on the re-read row, one withTenant
// transaction, audit, job). A refusal is `auth.forbidden` with a permission.denied audit entry.
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { approveMessages, discardMessages } from "@/features/message-approval/service";
import { retryMessage } from "@/features/message-log/service";
import type { RetryRefusal } from "@/features/message-log/types";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { AppError, Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

const input = z.object({ id: z.uuid() });

export type RetryActionResult = { ok: true } | { ok: false; reason: RetryRefusal } | { ok: false; error: AppError };

/** Retries a failed message once (owner and branch managers of its branch). */
export async function retryMessageAction(raw: unknown): Promise<RetryActionResult> {
  return handleStaffAction(async (): Promise<RetryActionResult> => {
    const session = await requireStaff();
    const parsed = input.safeParse(raw);
    if (!parsed.success) return { ok: false, reason: "not_found" };
    const request = auditRequestFromHeaders(await headers());
    const result = await retryMessage(session, parsed.data.id, undefined, { request });
    // The revalidation refreshes the open screen in this same round trip (no router.refresh() needed on
    // the client). That render happens inside this action request and is not a view (issue #314).
    // A refusal does not revalidate: the screen is stale (already retried), and refreshing it would
    // unmount the button and its dialog before the person could read why (a race the e2e test hit).
    // The client keeps the refusal on screen; the next load shows the real state.
    if (result.ok) {
      revalidatePath("/staff/messages");
      revalidatePath(`/staff/messages/${parsed.data.id}`);
    }
    return result;
  });
}

export type DecisionResult = Result<{ done: number; skipped: number }>;

async function decideAction(raw: unknown, decide: typeof approveMessages): Promise<DecisionResult> {
  return handleStaffAction(async (): Promise<DecisionResult> => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => decide({ tx, request }, session, raw));
    // Refreshes the queue and the open message in this same round trip.
    if (result.ok) {
      revalidatePath("/staff/messages", "layout");
    }
    return result;
  });
}

/** Approves the waiting messages the person sees (owner all branches, branch managers their own). */
export async function approveMessagesAction(raw: unknown): Promise<DecisionResult> {
  return decideAction(raw, approveMessages);
}

/** Discards the waiting messages the person sees; nothing is sent. */
export async function discardMessagesAction(raw: unknown): Promise<DecisionResult> {
  return decideAction(raw, discardMessages);
}
