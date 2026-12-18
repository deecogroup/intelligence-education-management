import "server-only";
import { env } from "@/lib/env";

/** Consent withdrawal in the portal (#175), behind FEATURE_CONSENT_WITHDRAWAL (ADR 0010 §5). */
export function consentWithdrawalEnabled(): boolean {
  return env().FEATURE_CONSENT_WITHDRAWAL === "on";
}
