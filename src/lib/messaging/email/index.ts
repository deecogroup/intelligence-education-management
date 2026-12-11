// Staff email channel: adapter, drivers, fake outbox and templates (issue #178).
export { getEmailChannel } from "./channels";
export { refuseUnsafeAddress } from "./guard";
export { readEmailOutbox, type EmailOutboxEntry } from "./outbox";
export { PASSWORD_RESET_VALID_MINUTES, STAFF_EMAIL_TYPES, passwordResetValidity, renderStaffEmail, type RenderedEmail, type StaffEmailType } from "./template";
export { isPermanentEmailError } from "./types";
export type * from "./types";
