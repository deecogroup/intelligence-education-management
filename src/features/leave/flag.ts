import "server-only";
import { env } from "@/lib/env";

/** Teacher leave requests and the notification bell (#104), behind FEATURE_LEAVE_REQUESTS. */
export function leaveRequestsEnabled(): boolean {
  return env().FEATURE_LEAVE_REQUESTS === "on";
}
