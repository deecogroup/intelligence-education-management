import { eq } from "drizzle-orm";
import { tenant, type Tx } from "@/db";

/** What `tenantToday` needs: a tenant-scoped transaction and an optional clock (tests). */
export type TodayDeps = { tx: Tx; now?: () => Date };

/** Today's date in the tenant's time zone (`YYYY-MM-DD`), with the zone (default `Asia/Ho_Chi_Minh`). */
export async function tenantToday(deps: TodayDeps, tenantId: string): Promise<{ today: string; timeZone: string }> {
  const [row] = await deps.tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
  const timeZone = row?.tz ?? "Asia/Ho_Chi_Minh";
  const now = deps.now?.() ?? new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return { today, timeZone };
}
