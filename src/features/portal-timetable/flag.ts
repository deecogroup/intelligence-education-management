import "server-only";
import { portalConsentEnabled } from "@/features/portal-consent/flag";

/**
 * The portal timetable (#44) shows child data, so it is on only where the consent step (#45)
 * comes first: it follows FEATURE_PORTAL_CONSENT (AC6). While that is off (staging, until the
 * legal check of defaults row 27), the portal home stays the placeholder and shows no child data.
 */
export function portalTimetableEnabled(): boolean {
  return portalConsentEnabled();
}
