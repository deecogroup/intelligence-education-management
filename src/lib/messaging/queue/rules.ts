// The sending rules applied to one message after fan-out (issue #80 AC2–AC4, ADR 0011 §3a, §4):
// type switched off, recipient still valid, consent, address, staff approval, quiet hours.
// Pure, so the order and every outcome are unit-tested.
import { CONSENT_EXEMPT_MESSAGE_TYPES, type MessageError, type MessageSendingMode, type MessageType } from "@/db/schema";

/** What app_message_rules(type, now) returned. */
export type MessageRules = {
  enabled: boolean;
  sendingMode: MessageSendingMode;
  timeZone: string;
  /** End of quiet hours when now is inside them, else null. */
  quietUntil: Date | null;
};

/** What app_message_recipient(id) returned. */
export type MessageRecipientFacts = {
  phone: string | null;
  linked: boolean;
  inBranch: boolean;
  recipientAllowed: boolean;
  messageRecipient: "parent" | "student" | "both" | null;
  messagesConsent: "granted" | "withdrawn" | null;
};

export type RulesDecision =
  | { kind: "skip"; status: "skipped_disabled" | "skipped_no_consent" }
  | { kind: "approval" }
  | { kind: "fail"; error: Extract<MessageError, "not_linked" | "recipient_not_allowed" | "no_address"> }
  | { kind: "hold"; until: Date }
  | { kind: "deliver" };

const CONSENT_EXEMPT: ReadonlySet<MessageType> = new Set(CONSENT_EXEMPT_MESSAGE_TYPES);

/**
 * The mode and the switch a message is judged by: the values stamped on it when it was filed
 * (`message.rule_sending_mode`, `message.rule_enabled`, 0143, ADR 0011 §3i), so a change of the
 * owner's setting applies to messages filed afterwards; rows filed before 0143 carry NULL and use
 * what app_message_rules returned now.
 */
export function filedRules(
  rules: MessageRules,
  filed: { ruleSendingMode: MessageSendingMode | null; ruleEnabled: boolean | null },
): MessageRules {
  return { ...rules, sendingMode: filed.ruleSendingMode ?? rules.sendingMode, enabled: filed.ruleEnabled ?? rules.enabled };
}

/**
 * In this order (first match wins; ADR 0011 §3i amends §8):
 * 1. the type is switched off → `skipped_disabled` (kept so the owner sees why nothing went out);
 * 2. the guardian is no longer linked or the student no longer in the branch → `not_linked`;
 *    the student's choice excludes this recipient → `recipient_not_allowed`;
 * 3. no `messages` consent granted (none recorded, or withdrawn) → `skipped_no_consent`, except
 *    the consent request while nothing is recorded (defaults row 27; skipped after a withdrawal,
 *    ADR 0010 §5; one-time codes never queue);
 * 4. no phone on record → `no_address`;
 * 5. the type needs staff approval and nobody approved this message yet → `waiting_approval`
 *    (defaults rows 53, 348: the mode filed with the message). The worker reaches this verdict
 *    only after the channel check and the rendering succeeded, so a message that would be skipped
 *    or fail anyway never reaches the queue and a waiting row stores its text;
 * 6. inside quiet hours (defaults row 2, tenant time zone) → held until they end. Replies to a
 *    parent's own message are exempt, but they arrive with inbound messages (week 4): until then
 *    every queued message is subject to quiet hours (ADR 0011 §4);
 * 7. otherwise deliver.
 * `approved`: the owner or a branch manager approved this message (`approval_decision`), so step 5
 * does not hold it again; every other step runs again.
 */
export function decideRules(type: MessageType, rules: MessageRules, recipient: MessageRecipientFacts, approved = false): RulesDecision {
  if (!rules.enabled) return { kind: "skip", status: "skipped_disabled" };
  if (!recipient.linked || !recipient.inBranch) return { kind: "fail", error: "not_linked" };
  if (!recipient.recipientAllowed) return { kind: "fail", error: "recipient_not_allowed" };
  // The consent request is exempt only while no decision is recorded; after a withdrawal it is
  // skipped too (ADR 0010 §5).
  const exempt = CONSENT_EXEMPT.has(type) && recipient.messagesConsent === null;
  if (!exempt && recipient.messagesConsent !== "granted") {
    return { kind: "skip", status: "skipped_no_consent" };
  }
  if (!recipient.phone) return { kind: "fail", error: "no_address" };
  if (rules.sendingMode === "staff_approval" && !approved) return { kind: "approval" };
  if (rules.quietUntil) return { kind: "hold", until: rules.quietUntil };
  return { kind: "deliver" };
}

/** What app_message_recipient_rate(id, now) returned (0045, ADR 0011 §3). */
export type RecipientRate = {
  /** Other messages to the same phone within the window: sent, or a call in flight or unknown. */
  recentCount: number;
  /** Tenant setting `messaging.max_per_recipient` (defaults row 107: 20). */
  maxPerRecipient: number;
  /** Tenant setting `messaging.recipient_window_hours` (defaults row 107: 24, rolling). */
  windowHours: number;
};

/**
 * The per-recipient rate check (ADR 0011 §3), a second guard against enqueue loops across
 * different related records: true when the phone already had the cap within the window, so this
 * message would exceed it. The worker then records `failed` / `rate_limited` and sends nothing
 * (final: a held message would trickle out of a loop for days; defaults row 107).
 */
export function rateLimited(rate: RecipientRate): boolean {
  return rate.recentCount >= rate.maxPerRecipient;
}
