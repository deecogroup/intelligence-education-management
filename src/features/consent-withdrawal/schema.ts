// Consent withdrawal (issue #175): input schema and the settings shape, shared by the service,
// the portal screen and the unit tests.
import { z } from "zod";
import { CONSENT_DECISIONS, PORTAL_CHANGEABLE_CONSENT_SCOPES, type ConsentScope } from "@/db/schema";

export const changeConsentSchema = z.strictObject({
  studentId: z.uuid(),
  scope: z.enum(PORTAL_CHANGEABLE_CONSENT_SCOPES),
  decision: z.enum(CONSENT_DECISIONS),
  /** Required to be true to withdraw the "portal" scope (the confirmation step). */
  confirm: z.boolean().optional(),
});
export type ChangeConsentInput = z.input<typeof changeConsentSchema>;

export type ConsentSettingsChild = {
  studentId: string;
  fullName: string;
  isSelf: boolean;
  isAdult: boolean;
  canChange: boolean;
  visible: boolean;
  scopes: Record<ConsentScope, { decision: "granted" | "withdrawn" | null; decidedAt: string | null }>;
};
