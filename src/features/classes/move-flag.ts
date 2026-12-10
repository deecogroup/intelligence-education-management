import "server-only";
import { env } from "@/lib/env";

/** Moving a student to another class of the same course (#144), behind FEATURE_STUDENT_MOVE until the parent message lands. */
export function studentMoveEnabled(): boolean {
  return env().FEATURE_STUDENT_MOVE === "on";
}
