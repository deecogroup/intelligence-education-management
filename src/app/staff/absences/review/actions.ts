"use server";

// Review queue of parents' absence messages (issue #134): record the absence, or dismiss the item. 0007 order:
// requireStaff first, then the service (authorize, zod, one withTenant transaction, audit, job). With
// FEATURE_ABSENCE_MESSAGES off both answer `not_found`. Neither revalidates: the screen that called keeps what
// it shows (the item is gone afterwards), and the list is read fresh on every visit.
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { dismissReviewItem, recordFromReview } from "@/features/absence-review/service";
import type { RecordFromReviewResult } from "@/features/absence-review/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { handleStaffAction } from "@/lib/permissions";

export async function recordFromReviewAction(raw: unknown): Promise<Result<RecordFromReviewResult>> {
  return handleStaffAction(async (): Promise<Result<RecordFromReviewResult>> => {
    const session = await requireStaff();
    if (!absenceMessagesEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => recordFromReview({ tx, request }, session, raw));
  });
}

export async function dismissReviewItemAction(raw: unknown): Promise<Result<{ done: true }>> {
  return handleStaffAction(async (): Promise<Result<{ done: true }>> => {
    const session = await requireStaff();
    if (!absenceMessagesEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => dismissReviewItem({ tx, request }, session, raw));
  });
}
