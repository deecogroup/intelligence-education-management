/**
 * Email channel (issue #178): staff emails (invitation, password reset, owner summary).
 * Same adapter shape as the one-time code and queue channels (ADR 0009 §3, ADR 0011): a driver
 * never throws for a delivery problem, never returns provider text, and never logs or returns
 * an address or a body. The provider is not decided (hosting decision, defaults row 79), so the
 * driver is chosen only by EMAIL_DRIVER.
 */

export const EMAIL_DRIVERS = ["fake", "smtp"] as const;
export type EmailDriverName = (typeof EMAIL_DRIVERS)[number];

/**
 * Why a driver did not take an email. Codes only.
 * - `invalid_address`, `fake_address_refused`, `rejected`: permanent, retrying cannot help.
 * - `send_failed`: transient (network, timeout, 4xx, provider or credentials problem): retry.
 */
export type EmailChannelError = "invalid_address" | "fake_address_refused" | "rejected" | "send_failed";

/** Failures that will not pass by retrying (the queue's PERMANENT_CHANNEL_ERRORS convention). */
export const PERMANENT_EMAIL_ERRORS: ReadonlySet<EmailChannelError> = new Set([
  "invalid_address",
  "fake_address_refused",
  "rejected",
]);

export function isPermanentEmailError(error: EmailChannelError): boolean {
  return PERMANENT_EMAIL_ERRORS.has(error);
}

export type EmailMessage = {
  tenantId: string;
  /** Recipient address of record. Never logged. */
  to: string;
  subject: string;
  /** Plain text body. Staff emails are text only. Never logged. */
  text: string;
};

export type EmailChannelResult =
  | { ok: true; providerMessageId: string; costVnd: number }
  | { ok: false; error: EmailChannelError };

export interface EmailChannel {
  readonly name: EmailDriverName;
  /** Must not throw for delivery problems. Cost in whole đồng, 0 when free or unknown. */
  send(message: EmailMessage): Promise<EmailChannelResult>;
}

/** What the drivers log: codes and counters only, never an address, subject or body. */
export type EmailLogEvent = {
  event: "email.send_failed";
  driver: EmailDriverName;
  error: EmailChannelError;
  /** SMTP reply code (e.g. 550) or Node error code (e.g. ETIMEDOUT) when there is one. */
  detail?: string;
};
export type EmailLogger = (event: EmailLogEvent) => void;
