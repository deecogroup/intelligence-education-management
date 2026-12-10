import type { EmailChannelError } from "./types";

// A pragmatic check, not RFC 5322: one `@`, no spaces or control characters (so no header
// injection through CR/LF), a dotted domain, at most 254 characters.
const ADDRESS = /^[^\s@<>(),;:\\"[\]]+@[^\s@<>(),;:\\"[\]]+\.[^\s@<>(),;:\\"[\]]+$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Domains reserved for documentation and tests (RFC 2606, RFC 6761): generated fake data uses them. */
const RESERVED_DOMAINS = ["example.com", "example.net", "example.org"] as const;
const RESERVED_SUFFIXES = [".example", ".test", ".invalid", ".localhost"] as const;

export function isReservedDomain(domain: string): boolean {
  const d = domain.toLowerCase();
  return (
    RESERVED_DOMAINS.some((r) => d === r || d.endsWith(`.${r}`)) ||
    RESERVED_SUFFIXES.some((s) => d.endsWith(s)) ||
    d === "localhost"
  );
}

export function isPlausibleAddress(address: string): boolean {
  return address.length <= 254 && !CONTROL.test(address) && ADDRESS.test(address);
}

/**
 * The check every real driver runs before any network call (as `refuseUnsafeRecipient` does for
 * phones, ADR 0009 §3): malformed addresses and generated fake addresses (reserved domains such
 * as example.com) never reach a provider. The fake driver does not use it. Returns null when the
 * address may be sent to.
 */
export function refuseUnsafeAddress(address: string): Extract<EmailChannelError, "invalid_address" | "fake_address_refused"> | null {
  if (!isPlausibleAddress(address)) return "invalid_address";
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return isReservedDomain(domain) ? "fake_address_refused" : null;
}

/** A subject must be a single line. */
export function isSafeSubject(subject: string): boolean {
  return subject.length > 0 && subject.length <= 200 && !CONTROL.test(subject);
}
