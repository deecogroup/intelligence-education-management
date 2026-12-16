// Registers the link minters of staff emails in the worker process (issue #178, ADR 0011 §9).
// Each story that owns a staff message type adds its registration here:
//   #77  registerStaffLinkMinter("staff_invitation", mintInvitationLink)
//   #179 registerStaffLinkMinter("password_reset", mintPasswordResetLink)
//   #181 registerStaffLinkMinter("data_export_ready", mintDataExportLink)
// A type without a minter fails with `internal_error` when the worker picks it up.
import { mintInvitationLink } from "@/lib/auth/staff-invitation/minter";
import { mintDataExportLink } from "@/features/data-export/minter";
import { mintPasswordResetLink } from "@/lib/auth/password-reset/minter";
import { registerStaffLinkMinter } from "@/lib/messaging/staff-message/minters";

export function registerStaffLinkMinters(): void {
  registerStaffLinkMinter("password_reset", (staffMessageId, tx) => mintPasswordResetLink(staffMessageId, tx));
  registerStaffLinkMinter("staff_invitation", (staffMessageId, tx) => mintInvitationLink(staffMessageId, tx));
  registerStaffLinkMinter("data_export_ready", (staffMessageId, tx) => mintDataExportLink(staffMessageId, tx));
}
