import "server-only";
import { env } from "@/lib/env";

/**
 * Manual discounts (#147), behind FEATURE_MANUAL_DISCOUNTS: "Đề xuất giảm giá" on an enrolment, the
 * owner's approvals list, the "price pending" marks on the enrolment and its payment schedule, and
 * the branch manager's price change as a request. Off: the actions answer not found and the pages are
 * not found. The database rules (migration 0151) are always in place.
 */
export function manualDiscountsEnabled(): boolean {
  return env().FEATURE_MANUAL_DISCOUNTS === "on";
}
