"use server";

// Placement tests of leads (issue #165): Server Actions for booking, cancelling and the result. 0007
// order: requireStaff, then the service (permission check, zod, one withTenant transaction, audit). A
// refusal is `auth.forbidden` with a permission.denied audit entry (handleStaffAction). Behind
// FEATURE_PLACEMENT_TESTS (off: not found). A successful write revalidates the student pages, so Next
// renders the open profile again inside the action response (no client refresh: a refresh is a second
// view audit entry, #314).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import type { PlacementSaved, PlacementRemoved } from "@/features/assessments/placement";
import { placementTestsEnabled } from "@/features/placement-tests/flag";
import { bookPlacementTest, cancelPlacementTest, deletePlacementResult, recordPlacementResult, type PlacementDeps } from "@/features/placement-tests/service";
import type { PlacementTestBooked } from "@/features/placement-tests/types";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction, type PermissionContext } from "@/lib/permissions";

async function run<T>(command: (deps: PlacementDeps, ctx: PermissionContext, raw: unknown) => Promise<Result<T>>, input: unknown): Promise<Result<T>> {
  const result = await handleStaffAction(async () => {
    const session = await requireStaff();
    if (!placementTestsEnabled()) return fail("not_found");
    const request = auditRequestFromHeaders(await headers());
    return withTenant(session.ctx, (tx) => command({ tx, request }, session, input));
  });
  if (result.ok || result.error.code === "conflict.stale" || result.error.code === "not_found") revalidatePath("/staff/students", "layout");
  return result;
}

/** AC1: book a lead into a room for a placement test (clash check, stage). */
export async function bookPlacementTestAction(input: unknown): Promise<Result<PlacementTestBooked>> {
  return run(bookPlacementTest, input);
}

/** Cancel a placement test that has no result. */
export async function cancelPlacementTestAction(input: unknown): Promise<Result<{ placementTestId: string }>> {
  return run(cancelPlacementTest, input);
}

/** AC2: enter or change the result (owner, branch manager, sales). */
export async function savePlacementResultAction(input: unknown): Promise<Result<PlacementSaved>> {
  return run(recordPlacementResult, input);
}

/** Remove a result. */
export async function removePlacementResultAction(input: unknown): Promise<Result<PlacementRemoved>> {
  return run(deletePlacementResult, input);
}
