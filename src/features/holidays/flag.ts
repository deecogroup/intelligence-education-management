import "server-only";
import { env } from "@/lib/env";

/** Closure re-plan (#102): impact preview after a closure is saved or removed, behind FEATURE_CLOSURE_REPLAN. */
export function closureReplanEnabled(): boolean {
  return env().FEATURE_CLOSURE_REPLAN === "on";
}
