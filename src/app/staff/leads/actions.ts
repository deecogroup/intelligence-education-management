"use server";

// Lead pipeline (issue #108): Server Actions. 0007 order: requireStaff, then the service (zod,
// authorize on the re-read row, one withTenant transaction, audit). A refusal is `auth.forbidden`
// with a permission.denied audit entry (handleStaffAction).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { listTrialSessions, type TrialSessionOption } from "@/features/classes/trial-places";
import { assignLead, createLead, moveLead, type LeadDeps } from "@/features/leads/service";
import { bookTrial, cancelTrial } from "@/features/trials/service";
import type { TrialBooked } from "@/features/trials/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

type Command<T> = (deps: LeadDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>;

/**
 * A successful write revalidates the lead list and the student pages (the trial list of the profile),
 * so Next renders the open screen again inside this Server Action response. That render is not a view
 * (page-view.ts), which is why the dialogs do not call router.refresh(): a client refresh is a plain
 * GET and writes a second view audit entry (issue #314).
 */
async function run<T>(command: Command<T>, input: unknown): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
  // A stale-version or not-found refusal also revalidates (the card of a removed lead disappears): the screen shows an old row, and the take button refreshed on any outcome.
  if (result.ok || result.error.code === "conflict.stale" || result.error.code === "not_found") {
    revalidatePath("/staff/leads", "layout");
    revalidatePath("/staff/students", "layout");
  }
  return result;
}

/** AC1: add a lead (student, parent and the first pipeline row). */
export async function createLeadAction(input: unknown) {
  return run(createLead, input);
}

/** AC3: move a lead to another stage (a reason is required for "lost"). */
export async function moveLeadAction(input: unknown) {
  return run(moveLead, input);
}

/** #109: give a lead to a salesperson, unassign it, share it out in turn, or (sales) take it. */
export async function assignLeadAction(input: unknown) {
  return run(assignLead, input);
}

/** #154 AC1-AC3: book a lead into a session as a trial (clash check, capacity, stage, confirmation). */
export async function bookTrialAction(input: unknown): Promise<Result<TrialBooked>> {
  return run(bookTrial, input);
}

/** #154: cancel a trial that has no attendance yet. */
export async function cancelTrialAction(input: unknown): Promise<Result<{ placeId: string }>> {
  return run(cancelTrial, input);
}

/** #154 AC1: the sessions of a branch a lead can be booked into, with their places left. */
export async function listTrialSessionsAction(input: unknown): Promise<Result<{ items: TrialSessionOption[]; more: boolean }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return withTenant(session.ctx, (tx) => listTrialSessions(tx, session, input));
  });
}
