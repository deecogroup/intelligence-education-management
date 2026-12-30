import "server-only";
import { env } from "@/lib/env";

/**
 * The center's own student fields (#172, ADR 0025), behind FEATURE_STUDENT_FIELDS: the settings screen, the fields on
 * the student form and profile, the import mapping targets and the fields teachers and HR see. Off: the actions
 * answer not found and the import offers no `custom:` target. The database part (migration 0178) is always in place.
 */
export function studentFieldsEnabled(): boolean {
  return env().FEATURE_STUDENT_FIELDS === "on";
}
