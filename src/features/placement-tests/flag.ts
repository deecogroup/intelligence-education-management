import "server-only";
import { env } from "@/lib/env";

/**
 * Placement tests (#165), behind FEATURE_PLACEMENT_TESTS: the "Kiểm tra đầu vào" section of a
 * lead's profile, the assigned teacher's result page and the suggested level on the enrol screen.
 * Off: the actions answer not found and the pages are not found.
 */
export function placementTestsEnabled(): boolean {
  return env().FEATURE_PLACEMENT_TESTS === "on";
}
