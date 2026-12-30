import "server-only";
import type { Tx } from "@/db";
import { can, type PermissionContext } from "@/lib/permissions";
import { getGuardianZaloStatus, type GuardianZaloState } from "@/lib/messaging/zalo-link/links";
import { zaloLinkingEnabled } from "./flag";

export type GuardianZalo = { state: GuardianZaloState; since: Date | null };
export type StudentZalo = { canWrite: boolean; byGuardian: Map<string, GuardianZalo> };

/**
 * What the screens of a student show about Zalo (ADR 0029 §6), or null: flag off, or a role that sees nothing
 * (HR, teacher). Never a Zalo id.
 */
export async function getStudentZalo(tx: Tx, ctx: PermissionContext, studentId: string, branchId: string): Promise<StudentZalo | null> {
  if (!zaloLinkingEnabled() || !can(ctx, "read", "zalo_links", branchId)) return null;
  const found = await getGuardianZaloStatus(tx, studentId);
  return {
    canWrite: can(ctx, "write", "zalo_links", branchId),
    byGuardian: new Map(found.map((r) => [r.guardianId, { state: r.state, since: r.since }])),
  };
}
