// No "server-only" marker: services and unit tests use it. Read side of the audit log for
// services that need to confirm that something happened (e.g. a closure was deleted).
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { PermissionContext } from "@/lib/permissions/map";
import type { AuditAction } from "./actions";

export type FoundAuditEntry = { branchId: string | null; data: Record<string, unknown> | null };

/**
 * Entries of the caller's tenant (filtered explicitly, as well as by row security) with this action and entity (newest first, at most 20), read under the
 * caller's row security: only what the signed-in role may read is found, so a restricted category
 * (tuition, pay, commission) is invisible to roles without access and the answer is "none". Uses
 * `audit_log_tenant_entity_idx`. Callers decide what the data and branch must say.
 */
export async function findAuditEntries(
  tx: Tx,
  ctx: Pick<PermissionContext, "tenantId">,
  q: { action: AuditAction; entityType: string; entityId: string },
): Promise<FoundAuditEntry[]> {
  const rows = (await tx.execute(sql`
    select branch_id::text as "branchId", data
      from audit_log
     where tenant_id = ${ctx.tenantId} and entity_type = ${q.entityType} and entity_id = ${q.entityId} and action = ${q.action}
     order by occurred_at desc, id desc
     limit 20`)) as unknown as FoundAuditEntry[];
  return rows;
}
