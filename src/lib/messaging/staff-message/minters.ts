// Link minters of staff emails (issue #178, ADR 0011 §9). The worker mints the single-use link of
// an email in the transaction that sets `sending`; what a link is (a set-password token of an
// invitation, a reset token) belongs to the story that owns the type: #77 registers the
// `staff_invitation` minter, #179 the `password_reset` one, each from its own module at worker
// start (src/jobs/staff-link-minters.ts). The consumer keeps only the token's hash, in its own
// table that references staff_message; the worker never stores or logs the link.
import type { StaffMessageType, Tx } from "@/db";

/** What a minter returns: the https link and how long it is valid, as a phrase ("60 phút"). */
export type StaffLink = { link: string; validity: string };

/**
 * Runs inside the delivery transaction (system actor of the tenant, the staff message row locked).
 * A retry mints again: the minter must make the earlier link of this message end. Throwing is an
 * unexpected error (retried 1, 5, 30 minutes later); the transaction is rolled back with it.
 */
export type StaffLinkMinter = (staffMessageId: string, tx: Tx) => Promise<StaffLink>;

export type StaffLinkMinters = Partial<Record<StaffMessageType, StaffLinkMinter>>;

const minters: StaffLinkMinters = {};

/** Registers the minter of a type; a second registration for the same type is a bug and throws. */
export function registerStaffLinkMinter(type: StaffMessageType, minter: StaffLinkMinter): void {
  if (minters[type]) throw new Error(`a link minter is already registered for ${type}`);
  minters[type] = minter;
}

/** Mints the link of a message of `type`; null when no minter is registered for it. */
export async function mintStaffLink(
  type: StaffMessageType,
  staffMessageId: string,
  tx: Tx,
  registry: StaffLinkMinters = minters,
): Promise<StaffLink | null> {
  const minter = registry[type];
  return minter ? minter(staffMessageId, tx) : null;
}

/** Tests only. */
export function clearStaffLinkMinters(): void {
  for (const k of Object.keys(minters)) delete minters[k as StaffMessageType];
}
