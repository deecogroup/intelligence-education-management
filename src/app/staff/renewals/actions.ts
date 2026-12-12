"use server";

// Renewal list (issue #127): Server Actions. 0007 order: requireStaff, then the service (zod,
// authorize on the re-read row, row lock and version check, one withTenant transaction, audit).
// A refusal is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
// Deadlock rule: none of these actions saves an enrolment; "enrol in the next course" opens the
// normal enrolment form, which commits on its own.
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { previewRenewalReminder, type RenewalReminderPreview } from "@/features/renewals/reminder-preview";
import { linkRenewal, markRenewalLost, recordRenewalContact, reopenRenewal, updateRenewal, type RenewalDeps } from "@/features/renewals/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

type Command = (deps: RenewalDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<{ version: number }>>;

/**
 * A successful write revalidates the list: Next renders it again inside this Server Action response,
 * which page-view.ts does not count as a view (issue #314). The client must not call router.refresh().
 */
async function run(command: Command, input: unknown): Promise<Result<{ version: number }>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
  if (result.ok) revalidatePath("/staff/renewals", "layout");
  return result;
}

/** Records a contact with the family (and optionally marks the renewal's task done). */
export async function recordRenewalContactAction(input: unknown) {
  return run(recordRenewalContact, input);
}

/** Marks a renewal lost: a leaving reason is required (a note too for "other"). */
export async function markRenewalLostAction(input: unknown) {
  return run(markRenewalLost, input);
}

/** Links a later enrolment of the student to the renewal by hand. */
export async function linkRenewalAction(input: unknown) {
  return run(linkRenewal, input);
}

/** Reopens a renewed or lost renewal (owner and branch managers). */
export async function reopenRenewalAction(input: unknown) {
  return run(reopenRenewal, input);
}

/** Changes the next course and/or the credited salesperson. */
export async function updateRenewalAction(input: unknown) {
  return run(updateRenewal, input);
}

/**
 * Staff preview of a renewal reminder (issue #128 AC3): the text the family would get, with a
 * placeholder link. Inserts no message; audited (`renewal.reminder_previewed`). Nothing changes,
 * so nothing is revalidated.
 */
export async function previewRenewalReminderAction(input: unknown): Promise<Result<RenewalReminderPreview>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const h = await headers();
    const request = auditRequestFromHeaders(h);
    const host = h.get("host") ?? "localhost";
    const origin = `${/^(localhost|127\.0\.0\.1)([:.]|$)/.test(host) || host.endsWith(".localhost") || host.includes(".localhost:") ? "http" : "https"}://${host}`;
    return withTenant(session.ctx, (tx) => previewRenewalReminder({ tx, request, origin }, session, input));
  });
}
