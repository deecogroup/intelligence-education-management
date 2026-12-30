import "server-only";
import { env } from "@/lib/env";

/** FEATURE_SUPPORT_ACCESS (ADR 0027 §9): the center owner's screens. Off: "not found" and no menu entry. */
export function supportAccessEnabled(): boolean {
  return env().FEATURE_SUPPORT_ACCESS === "on";
}
