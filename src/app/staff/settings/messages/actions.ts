"use server";

// Settings → Messages (issue #130): the owner's saves. 0007 order: requireStaff, then the service
// (zod, authorize write message_templates, withTenant transaction, audit). A refusal is
// `auth.forbidden` with a permission.denied audit entry (handleStaffAction). The actions revalidate
// the screens in the same round trip, so the client does not refresh or navigate after them.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { resetMessageTemplate, saveMessageSetting, saveMessageTemplate } from "@/features/message-templates/service";
import type { SavedSetting, SavedTemplate } from "@/features/message-templates/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

function refresh() {
  revalidatePath("/staff/settings/messages", "layout");
  // The "Nhắc học phí" switch of Center rules reads the same rows.
  revalidatePath("/staff/settings/rules");
}

/** A new revision of one type's text for one channel (and the Zalo template id). */
export async function saveMessageTemplateAction(input: unknown): Promise<Result<SavedTemplate>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => saveMessageTemplate({ tx, request }, session, input));
    if (result.ok) refresh();
    return result;
  });
}

/** Back to the built-in text of a type and channel. */
export async function resetMessageTemplateAction(input: unknown): Promise<Result<{ revision: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => resetMessageTemplate({ tx, request }, session, input));
    if (result.ok) refresh();
    return result;
  });
}

/** Sending mode and on/off of one type; applies to messages created afterwards. */
export async function saveMessageSettingAction(input: unknown): Promise<Result<SavedSetting>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => saveMessageSetting({ tx, request }, session, input));
    if (result.ok) refresh();
    return result;
  });
}
