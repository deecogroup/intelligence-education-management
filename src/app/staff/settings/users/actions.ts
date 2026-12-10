"use server";

// Settings → Users (issue #77): add, edit, resend an invitation, deactivate and reactivate a login.
// 0007 order: handleStaffAction → requireStaff → audit request → withTenant → service (which
// authorizes first: owner only; a refusal is `auth.forbidden` with a permission.denied audit entry).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { createUser, deactivateUser, reactivateUser, resendInvitation, updateUser } from "@/features/users/service";

const PATH = "/staff/settings/users";

export async function createUserAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => createUser({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function updateUserAction(input: unknown): Promise<Result<{ id: string; version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => updateUser({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function resendInvitationAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => resendInvitation({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function deactivateUserAction(input: unknown): Promise<Result<{ id: string; devicesSignedOut: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => deactivateUser({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}

export async function reactivateUserAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    const result = await withTenant(session.ctx, (tx) => reactivateUser({ tx, request }, session, input));
    if (result.ok) revalidatePath(PATH);
    return result;
  });
}
