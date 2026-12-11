import "server-only";
import { env } from "@/lib/env";

/**
 * Next-level class proposal (#146), behind FEATURE_NEXT_LEVEL. Effective only with
 * FEATURE_WAITING_LISTS on: the confirmed proposal lives on the new class's waiting list.
 */
export function nextLevelEnabled(): boolean {
  const e = env();
  return e.FEATURE_NEXT_LEVEL === "on" && e.FEATURE_WAITING_LISTS === "on";
}
