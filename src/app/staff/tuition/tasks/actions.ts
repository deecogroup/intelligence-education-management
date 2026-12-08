"use server";

// Follow-up tasks (issue #118): Server Action for recording a contact outcome, marking a task
// done and reassigning it. 0007 order: requireStaff, then the service (zod, authorize the branch
// of the re-read task, withTenant transaction, audit). A refusal is `auth.forbidden` with a
// permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { updateTask } from "@/features/follow-ups/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function updateFollowUpTaskAction(input: unknown): Promise<Result<{ id: string; status: "open" | "done" | "closed" }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => updateTask({ tx, request }, session, input));
  });
}
