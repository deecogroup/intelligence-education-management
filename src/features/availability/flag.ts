import "server-only";
import { env } from "@/lib/env";

/** Teacher availability screens (#103), behind FEATURE_TEACHER_AVAILABILITY. */
export function teacherAvailabilityEnabled(): boolean {
  return env().FEATURE_TEACHER_AVAILABILITY === "on";
}
