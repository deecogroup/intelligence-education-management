import { isFakePhone, isVnMobile } from "@/lib/phone";
import type { ChannelError } from "./types";

/**
 * The check every real channel (SMS, Zalo) runs before any network call (ADR 0009 §3):
 * generated fake numbers (0100…) never reach a provider, and only Vietnamese mobile numbers
 * are sent to. Returns null when the number may be sent to. The fake channel does not use it:
 * it never sends anything anywhere.
 */
export function refuseUnsafeRecipient(phone: string): Extract<ChannelError, "invalid_phone" | "fake_phone_refused"> | null {
  if (isFakePhone(phone)) return "fake_phone_refused";
  if (!isVnMobile(phone)) return "invalid_phone";
  return null;
}
