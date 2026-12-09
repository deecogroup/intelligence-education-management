import "server-only";
import { headers } from "next/headers";
import { connection } from "next/server";
import { withTenant } from "@/db";
import { auditRequestFromHeaders } from "@/lib/audit";
import type { StaffSession } from "@/lib/auth";
import { auditForbidden, checkPageAccess, ForbiddenError } from "@/lib/permissions";
import { salesMaySeeRules } from "./access";

/**
 * Page check for Settings → Commission rules: the map (checkPageAccess, audited once per refused visit),
 * then for sales the setting `commission.sales_see_rules`. A refusal is audited the same way
 * (`permission.denied`, key `commission_rules.read`) and the page shows <ForbiddenState />.
 */
export async function checkCommissionRulesPage(session: StaffSession): Promise<boolean> {
  if (!(await checkPageAccess(session, "read", "commission_rules"))) return false;
  if (session.role !== "sales") return true;
  if (await withTenant(session.ctx, (tx) => salesMaySeeRules(tx))) return true;
  await connection();
  const refusal = new ForbiddenError({ ctx: session, action: "read", resource: "commission_rules", reason: "role" });
  await auditForbidden(refusal, auditRequestFromHeaders(await headers()));
  return false;
}
