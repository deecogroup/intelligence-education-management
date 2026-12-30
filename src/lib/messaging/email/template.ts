import { createTranslator } from "next-intl";
import vi from "../../../../messages/vi.json";
import { STAFF_MESSAGE_TYPES, type StaffMessageType } from "@/db/schema";
import type { Locale } from "@/i18n/config";

/**
 * Staff emails that carry one link and nothing else (docs/content/messages/staff-emails.md). Not family
 * messages: they never go through `message`. The weekly owner summary has figures and its own renderer (ADR 0023 §5).
 */
export type StaffEmailType = Exclude<StaffMessageType, "owner_weekly_summary">;
export const STAFF_EMAIL_TYPES = STAFF_MESSAGE_TYPES.filter((t): t is StaffEmailType => t !== "owner_weekly_summary");

/** A password reset link is valid for 60 minutes (issue #179). Change here and in the text together. */
export const PASSWORD_RESET_VALID_MINUTES = 60;

export type RenderedEmail = { subject: string; text: string };

const KEYS: Record<StaffEmailType, "invitation" | "passwordReset" | "dataExportReady"> = {
  staff_invitation: "invitation",
  password_reset: "passwordReset",
  data_export_ready: "dataExportReady",
};

/**
 * Renders a staff email from `messageTemplates.staffEmail` in the Vietnamese messages. Only the
 * center's name, the link and the validity go in: no person's name, no other personal data. The
 * `link` is a single-use https link made by the caller (#179 for reset); `validity` is a phrase
 * such as "60 phút" or "7 ngày" (the invitation lifetime is a decision of the invite story).
 */
export function renderStaffEmail(input: {
  locale: Locale;
  type: StaffEmailType;
  centerName: string;
  link: string;
  validity: string;
}): RenderedEmail {
  const t = createTranslator({ locale: input.locale, messages: vi, namespace: `messageTemplates.staffEmail.${KEYS[input.type]}` });
  const values = { centerName: input.centerName.trim(), link: input.link, validity: input.validity };
  return { subject: t("subject", values), text: t("body", values) };
}

/** A staff invitation link is valid for 72 hours (issue #77; the database allows 72 at most). Change here and in contract.ts together. */
export const STAFF_INVITATION_VALID_HOURS = 72;

/** `72 giờ` for the staff invitation. */
export function staffInvitationValidity(locale: Locale = "vi"): string {
  const t = createTranslator({ locale, messages: vi, namespace: "messageTemplates.staffEmail" });
  return t("hours", { count: STAFF_INVITATION_VALID_HOURS });
}

/** `60 phút` for the password reset. */
export function passwordResetValidity(locale: Locale = "vi"): string {
  const t = createTranslator({ locale, messages: vi, namespace: "messageTemplates.staffEmail" });
  return t("minutes", { count: PASSWORD_RESET_VALID_MINUTES });
}
