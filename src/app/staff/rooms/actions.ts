"use server";

// Rooms (issue #35): Server Actions for the room form. 0007 order: requireStaff, then the
// service (zod, authorize per branch on the re-read row, withTenant transaction, audit). A
// refusal is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { createRoom, deleteRoom, updateRoom } from "@/features/rooms/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function createRoomAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => createRoom({ tx, request }, session, input));
  });
}

export async function updateRoomAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => updateRoom({ tx, request }, session, input));
  });
}

export async function deleteRoomAction(input: unknown): Promise<Result<{ id: string }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => deleteRoom({ tx, request }, session, input));
  });
}
