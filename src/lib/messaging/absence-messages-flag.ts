import { env } from "@/lib/env";

/**
 * Absence reports from Zalo messages (#136, ADR 0030), behind FEATURE_ABSENCE_MESSAGES: the reading job, the
 * sweep and the message type on the staff screens. No "server-only": the worker imports it.
 */
export function absenceMessagesEnabled(config: { FEATURE_ABSENCE_MESSAGES: "on" | "off" } = env()): boolean {
  return config.FEATURE_ABSENCE_MESSAGES === "on";
}

/**
 * The message types the staff screens offer (the log filter, message settings): the absence question and the
 * Zalo invitation (#137) only with their feature on.
 */
export function offeredMessageTypes<T extends string>(
  types: readonly T[],
  enabled: boolean = absenceMessagesEnabled(),
  zaloLinking: boolean = env().FEATURE_ZALO_LINKING === "on",
): T[] {
  return types.filter((t) => (enabled || t !== "absence_follow_up") && (zaloLinking || t !== "zalo_follow_invite"));
}
