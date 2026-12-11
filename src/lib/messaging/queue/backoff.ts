// Retry schedule of a channel failure (issue #80 AC5): the first attempt and 3 retries, 1, 5 and
// 30 minutes after the attempt before, then the message is failed with the error code.

export const RETRY_DELAYS_MINUTES = [1, 5, 30] as const;
/** Attempts of one message before it fails: the first one plus one per retry delay. */
export const MAX_DELIVERY_ATTEMPTS = RETRY_DELAYS_MINUTES.length + 1;

/**
 * When to try again after the attempt numbered `attempts` (1 = the first) failed for a reason
 * that may pass (`send_failed`); null when the retries are used up. `message.attempts` counts
 * delivery attempts, not channel calls: a Zalo try and its SMS fallback (once per message) are
 * one attempt, so a fallback never uses up a retry.
 */
export function nextRetryAt(attempts: number, now: Date): Date | null {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error(`nextRetryAt: attempts must be >= 1, got ${attempts}`);
  const minutes = RETRY_DELAYS_MINUTES[attempts - 1];
  return minutes === undefined ? null : new Date(now.getTime() + minutes * 60_000);
}
