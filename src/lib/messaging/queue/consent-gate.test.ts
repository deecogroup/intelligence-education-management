// Security review (issue #187 AC4): consent is enforced before a message is sent, for EVERY message
// type, not only the ones the other tests name. A new type is gated automatically; only the types in
// CONSENT_EXEMPT_MESSAGE_TYPES may skip a missing consent, and never after a withdrawal.
import { describe, expect, it } from "vitest";
import { CONSENT_EXEMPT_MESSAGE_TYPES, MESSAGE_TYPES } from "@/db";
import { decideRules, type MessageRecipientFacts, type MessageRules } from "./rules";

const rules: MessageRules = { enabled: true, sendingMode: "automatic", timeZone: "Asia/Ho_Chi_Minh", quietUntil: null };
const facts = (messagesConsent: MessageRecipientFacts["messagesConsent"]): MessageRecipientFacts => ({
  phone: "0100000001",
  linked: true,
  inBranch: true,
  recipientAllowed: true,
  messageRecipient: "parent",
  messagesConsent,
});

describe("consent gate before sending", () => {
  it("only the consent request is exempt", () => {
    expect([...CONSENT_EXEMPT_MESSAGE_TYPES]).toEqual(["consent_request"]);
  });

  it.each([...MESSAGE_TYPES])("%s: never delivered after a withdrawal", (type) => {
    expect(decideRules(type, rules, facts("withdrawn"))).toEqual({ kind: "skip", status: "skipped_no_consent" });
    // not even with staff approval already given
    expect(decideRules(type, { ...rules, sendingMode: "staff_approval" }, facts("withdrawn"), true)).toEqual({
      kind: "skip",
      status: "skipped_no_consent",
    });
  });

  it.each([...MESSAGE_TYPES])("%s: without a recorded decision, delivered only if exempt", (type) => {
    const exempt = (CONSENT_EXEMPT_MESSAGE_TYPES as readonly string[]).includes(type);
    expect(decideRules(type, rules, facts(null))).toEqual(exempt ? { kind: "deliver" } : { kind: "skip", status: "skipped_no_consent" });
  });

  it.each([...MESSAGE_TYPES])("%s: delivered with consent granted", (type) => {
    expect(decideRules(type, rules, facts("granted"))).toEqual({ kind: "deliver" });
  });
});
