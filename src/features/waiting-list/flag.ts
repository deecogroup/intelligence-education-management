import "server-only";
import { env } from "@/lib/env";

/** Waiting list of a planned class, "schedule later" and the class opening (#145), behind FEATURE_WAITING_LISTS. */
export function waitingListsEnabled(): boolean {
  return env().FEATURE_WAITING_LISTS === "on";
}
