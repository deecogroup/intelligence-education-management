import "server-only";
import { env } from "@/lib/env";

/**
 * The weekly owner summary by email (#162, ADR 0023), behind FEATURE_WEEKLY_SUMMARY: Settings → Báo cáo tuần and the
 * five-minute check (queue owner.weekly_summary). Off: the settings page is not found and the worker does not schedule
 * the job. The database part (migration 0182) is always in place.
 */
export function weeklySummaryEnabled(): boolean {
  return env().FEATURE_WEEKLY_SUMMARY === "on";
}
