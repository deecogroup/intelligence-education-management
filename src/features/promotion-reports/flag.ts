import "server-only";
import { env } from "@/lib/env";

/**
 * Discount, referral and promotion usage reports (#166), behind FEATURE_PROMOTION_REPORTS: the page
 * Reports > Promotions and its Excel export. Off: the page and the export answer not found and the
 * menu entry is hidden. Nothing is written by the report, so there is no database rule behind it.
 */
export function promotionReportsEnabled(): boolean {
  return env().FEATURE_PROMOTION_REPORTS === "on";
}
