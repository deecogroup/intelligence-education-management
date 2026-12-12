import { env } from "@/lib/env";

/**
 * Schedule change messages (#139), behind FEATURE_SCHEDULE_MESSAGES: the worker's schedule.notices
 * job and the portal timetable marks. No "server-only": the worker process imports it too.
 */
export function scheduleMessagesEnabled(config: { FEATURE_SCHEDULE_MESSAGES: "on" | "off" } = env()): boolean {
  return config.FEATURE_SCHEDULE_MESSAGES === "on";
}
