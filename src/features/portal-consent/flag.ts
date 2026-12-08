import "server-only";
import { env } from "@/lib/env";

/** Portal consent screen (#45), behind FEATURE_PORTAL_CONSENT until the legal check (row 27). */
export function portalConsentEnabled(): boolean {
  return env().FEATURE_PORTAL_CONSENT === "on";
}
