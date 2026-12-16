"use server";

// The assigned teacher's placement results (issue #165 AC3): the teacher of a test's booking enters
// the result of that test and changes or removes only a result they entered. 0007 order: requireStaff,
// then the service; row security decides which tests and results the teacher reaches. Behind
// FEATURE_PLACEMENT_TESTS (off: not found).
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { withTenant } from "@/db";
import type { PlacementRemoved, PlacementSaved } from "@/features/assessments/placement";
import { placementTestsEnabled } from "@/features/placement-tests/flag";
import { deletePlacementResult, recordPlacementResult, type PlacementDeps } from "@/features/placement-tests/service";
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
  if (result.ok || result.error.code === "conflict.stale" || result.error.code === "not_found") revalidatePath("/teacher/placement-tests", "layout");
  return result;
}

export async function saveMyPlacementResultAction(input: unknown): Promise<Result<PlacementSaved>> {
  return run(recordPlacementResult, input);
}

export async function removeMyPlacementResultAction(input: unknown): Promise<Result<PlacementRemoved>> {
  return run(deletePlacementResult, input);
}
