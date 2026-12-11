import "server-only";
import { env } from "@/lib/env";

/**
 * Make-up scheduling (#126), behind FEATURE_MAKEUP_SCHEDULING: the schedule, unbook and
 * booking-mark actions, their buttons and the teacher's separate make-up sheet. The attendance
 * save's make-up sync is not behind it (it does nothing without make-up places).
 */
export function makeupSchedulingEnabled(): boolean {
  return env().FEATURE_MAKEUP_SCHEDULING === "on";
}
