"use server";

// Settings → Center rules (issue #78, ADR 0013): the owner's save. 0007 order: requireStaff,
// then the service (zod, authorize write center_rules, withTenant transaction, audit). A refusal
// is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { saveCenterRules, setTuitionReminders, type CenterRulesSaved } from "@/lib/settings";

export async function saveCenterRulesAction(
  input: unknown,
): Promise<Result<CenterRulesSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) =>
      saveCenterRules({ tx, request }, session, input),
    );
    if (result.ok) {
      revalidatePath("/staff/settings/rules");
      // Owner alerts (#161): the alert settings share this save; the panel is right as soon as the owner saves.
      revalidatePath("/staff/settings/alerts");
      revalidatePath("/staff/overview", "layout");
    }
    return result;
  });
}

/** The owner's "Nhắc học phí" switch (issue #119): both tuition reminder types on or off. */
export async function setTuitionRemindersAction(
  input: unknown,
): Promise<Result<{ enabled: boolean; changed: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) =>
      setTuitionReminders({ tx, request }, session, input),
    );
    if (result.ok) revalidatePath("/staff/settings/rules");
    return result;
  });
}
