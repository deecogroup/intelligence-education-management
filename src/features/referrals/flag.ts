import "server-only";
import { env } from "@/lib/env";

/**
 * Referrals (#149), behind FEATURE_REFERRALS: Lead detail > "Người giới thiệu", Promotions > Referrals
 * and the reward job (queue referral.reward). Off: the actions answer not found, the pages are not
 * found and the worker does not schedule the job, so no referral is rewarded. The database rules
 * (0055, 0149) are always in place.
 */
export function referralsEnabled(): boolean {
  return env().FEATURE_REFERRALS === "on";
}
