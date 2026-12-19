import "server-only";
import { env } from "@/lib/env";

/**
 * The owner's approvals inbox "Cần duyệt" on the phone (#163), behind FEATURE_OWNER_APPROVALS: the list, the decision
 * screens and their actions. Off: the pages are not found and the actions answer not found. The decisions themselves
 * are the existing functions of each module, which are always in place.
 */
export function ownerApprovalsEnabled(): boolean {
  return env().FEATURE_OWNER_APPROVALS === "on";
}
