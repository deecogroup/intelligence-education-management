import { env } from "@/lib/env";

/**
 * Absence reports from Zalo messages (#136, ADR 0030), behind FEATURE_ABSENCE_MESSAGES: the reading job, the
 * sweep and the message type on the staff screens. No "server-only": the worker imports it.
 */
export function absenceMessagesEnabled(config: { FEATURE_ABSENCE_MESSAGES: "on" | "off" } = env()): boolean {
  return config.FEATURE_ABSENCE_MESSAGES === "on";
}

/** The message types the staff screens offer (the log filter, message settings): the question only with the feature on. */
export function offeredMessageTypes<T extends string>(types: readonly T[], enabled: boolean = absenceMessagesEnabled()): T[] {
  return types.filter((t) => enabled || t !== "absence_follow_up");
}
