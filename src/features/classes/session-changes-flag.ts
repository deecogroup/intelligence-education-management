import "server-only";
import { env } from "@/lib/env";

/** One-off session changes (#101), behind FEATURE_SESSION_CHANGES until the story is done. */
export function sessionChangesEnabled(): boolean {
  return env().FEATURE_SESSION_CHANGES === "on";
}
