import "server-only";
import { withTenant } from "@/db";
import type { StaffSession } from "@/lib/auth";
import { ownerAlertsEnabled } from "./flag";
import { listOpenOwnerAlerts, mayReadOwnerAlerts, readOwnerAlertSettings } from "./service";
import type { OwnerAlertItem, OwnerAlertSettings } from "./types";

/**
 * What the overview's alert panel shows (issue #161): null when the flag is off, the user may not see alerts (an
 * accountant while `alerts.accountant_access` is off, HR, sales, teachers; no audited refusal, the overview itself is
 * open to some of them) or nothing is open. `branchId` is the page's branch filter (null: every branch).
 */
export async function loadOwnerAlertPanel(
  session: StaffSession,
  branchId: string | null,
): Promise<{ items: OwnerAlertItem[]; settings: OwnerAlertSettings } | null> {
  if (!ownerAlertsEnabled()) return null;
  return withTenant(session.ctx, async (tx) => {
    if (!(await mayReadOwnerAlerts(tx, session))) return null;
    const items = await listOpenOwnerAlerts(tx, session, { branchIds: branchId ? [branchId] : undefined });
    if (items.length === 0) return null;
    return { items, settings: await readOwnerAlertSettings(tx) };
  });
}
