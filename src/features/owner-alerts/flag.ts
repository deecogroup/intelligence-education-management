import "server-only";
import { env } from "@/lib/env";

/**
 * Owner alerts (#161), behind FEATURE_OWNER_ALERTS: the alert panel on the overview, the bell item, Settings → Cảnh báo
 * and the daily job (queue owner.alerts). Off: the panel is not shown, the settings page is not found and the worker does
 * not schedule the job. The database part (migration 0155) is always in place.
 */
export function ownerAlertsEnabled(): boolean {
  return env().FEATURE_OWNER_ALERTS === "on";
}
