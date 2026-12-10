// Registers the link minters of staff emails in the worker process (issue #178, ADR 0011 §9).
// Each story that owns a staff message type adds its registration here:
//   #77  registerStaffLinkMinter("staff_invitation", mintInvitationLink)
//   #179 registerStaffLinkMinter("password_reset", mintPasswordResetLink)
// A type without a minter fails with `internal_error` when the worker picks it up.
export function registerStaffLinkMinters(): void {
  // No minter yet: the consumers land in #77 and #179.
}
