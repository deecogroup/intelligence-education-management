import "server-only";
import { env } from "@/lib/env";

/** Staff weekly calendar (#140), behind FEATURE_WEEKLY_CALENDAR. */
export function weeklyCalendarEnabled(): boolean {
  return env().FEATURE_WEEKLY_CALENDAR === "on";
}
