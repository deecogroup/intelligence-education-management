import "server-only";
import { env } from "@/lib/env";

/**
 * Vouchers and gifts (#148), behind FEATURE_VOUCHERS: Promotions > Vouchers, the voucher code field on
 * the enrol form and the gift section of an enrolment. Off: the actions answer not found and the pages
 * are not found; the calculator ignores any code.
 */
export function vouchersEnabled(): boolean {
  return env().FEATURE_VOUCHERS === "on";
}
