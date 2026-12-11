import "server-only";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { waitingListsEnabled } from "@/features/waiting-list/flag";

/** The bell and the list page show when a feature that writes notifications is on (leave #104, waiting lists #145). */
export function notificationsEnabled(): boolean {
  return leaveRequestsEnabled() || waitingListsEnabled();
}
