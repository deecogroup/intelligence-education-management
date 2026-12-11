"use server";

// Room calendar (issue #107): Server Actions for booking, moving and cancelling a room. 0007
// order: requireStaff, then the service (permission check, zod, one withTenant transaction,
// audit). A refusal is `auth.forbidden` with a permission.denied audit entry (handleStaffAction).
import { headers } from "next/headers";
import { withTenant } from "@/db";
import { cancelRoomBooking, createRoomBooking, updateRoomBooking, type BookingSaved } from "@/features/room-bookings/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import type { Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";

export async function createRoomBookingAction(input: unknown): Promise<Result<BookingSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => createRoomBooking({ tx, request }, session, input));
  });
}

export async function updateRoomBookingAction(input: unknown): Promise<Result<BookingSaved>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => updateRoomBooking({ tx, request }, session, input));
  });
}

export async function cancelRoomBookingAction(input: unknown): Promise<Result<{ id: string; version: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => cancelRoomBooking({ tx, request }, session, input));
  });
}
