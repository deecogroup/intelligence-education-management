// URL state and input schema of the sales dashboard (issue #164): `month` (YYYY-MM), `branch`,
// `salesUserId`. Pure. Lenient: a malformed value is dropped and reported, never thrown.
import { z } from "zod";
import { parseCommissionParams, pickerMonths, type CommissionParams } from "@/features/commission/params";

export type DashboardParams = CommissionParams;

export const parseDashboardParams = (raw: Record<string, string | string[] | undefined>): DashboardParams => parseCommissionParams(raw);
export { pickerMonths };

/** The service input: all optional. */
export const dashboardSchema = z.strictObject({
  month: z.string().trim().optional(),
  branchId: z.uuid().optional(),
  salesUserId: z.uuid().optional(),
});

export function dashboardQuery(p: { month?: string | null; branchId?: string | null; salesUserId?: string | null }): string {
  const s = new URLSearchParams();
  if (p.month) s.set("month", p.month);
  if (p.branchId) s.set("branch", p.branchId);
  if (p.salesUserId) s.set("salesUserId", p.salesUserId);
  const q = s.toString();
  return q ? `?${q}` : "";
}
