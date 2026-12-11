import "server-only";
import { env } from "@/lib/env";

/** The substitute picker (#106), behind FEATURE_SUBSTITUTES (it opens from the cover list of FEATURE_LEAVE_REQUESTS). */
export function substitutesEnabled(): boolean {
  return env().FEATURE_SUBSTITUTES === "on";
}
