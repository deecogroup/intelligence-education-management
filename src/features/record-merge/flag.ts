import "server-only";
import { env } from "@/lib/env";

/**
 * Merging duplicate records (#171), behind FEATURE_RECORD_MERGE: "Gộp hồ sơ" on a student's and a
 * parent's profile, the side-by-side view and the confirm step (owner and branch managers). Off: the
 * actions answer not found and the pages are not found. The database part (migration 0153:
 * app_merge_students, app_merge_parents, record_merge) is always in place.
 */
export function recordMergeEnabled(): boolean {
  return env().FEATURE_RECORD_MERGE === "on";
}
