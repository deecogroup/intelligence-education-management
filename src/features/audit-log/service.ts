// Audit log viewer (issue #180, platform). Rules:
// - Who: the owner only (permission resource `settings`). Anyone else gets a 403 (audited by the
//   page's access check) before any query. Row security repeats it (audit_log reads).
// - Everything runs as the caller. Restricted values are masked again with can() (./changes.ts).
// - Newest first, keyset paging on (occurred_at, id) with a microsecond cursor.
// - The list never selects the request id, IP address or user agent.
// - Viewing writes `audit_log.viewed` (entity = the tenant) with the filters used, in the same
//   transaction, after the list was read (so the page does not list its own view).
import "server-only";
import { sql } from "drizzle-orm";
import { withTenant, type Tx } from "@/db";
import { addDays } from "@/features/message-log/params";
import { localMidnightUtc } from "@/features/commission/form";
import { isSupportViewCode } from "@/features/support-access/center/service";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { auditPageView, type PageViewRequest } from "@/lib/audit";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { auditActorOf, changesFor } from "./changes";
import { viewedMetadata } from "./params";
import {
  AUDIT_LOG_PAGE_SIZE,
  type AuditLogCursor,
  type AuditLogFilters,
  type AuditLogPage,
  type AuditLogRow,
  type AuditUserOption,
} from "./types";

export type AuditLogDeps = { tx?: Tx; request?: PageViewRequest };

const run = <T>(ctx: PermissionContext, deps: AuditLogDeps, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  deps.tx ? fn(deps.tx) : withTenant({ ...ctx, branchIds: [...ctx.branchIds] }, fn);

/** Resource that decides who reads the audit log: the owner-only `settings`. */
export const AUDIT_LOG_RESOURCE = "settings" as const;

type RowDb = {
  id: string;
  occurred_at: string;
  occurred_at_key: string;
  actor_type: "user" | "anonymous" | "system" | "platform";
  actor_user_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  branch_id: string | null;
  branch_name: string | null;
  data: Record<string, unknown> | null;
  support_code: string | null;
};

function toRow(ctx: PermissionContext, r: RowDb): AuditLogRow {
  const shown = changesFor(ctx, r.action, r.data, r.branch_id);
  const actor = auditActorOf(r);
  return {
    id: r.id,
    occurredAt: new Date(r.occurred_at),
    actor: actor.type === "platform" && r.support_code ? { ...actor, supportCode: r.support_code } : actor,
    ...(r.action.startsWith("support.") && isSupportViewCode(r.data?.view) ? { supportView: r.data.view } : {}),
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id,
    branchId: r.branch_id,
    branchName: r.branch_name,
    changes: shown.changes,
    masked: shown.masked,
    restricted: shown.restricted,
  };
}

/**
 * One page of entries in the local-day range with the filters, newest first. Writes
 * `audit_log.viewed` once per call.
 */
export async function listAuditLog(
  ctx: PermissionContext,
  filters: AuditLogFilters,
  cursor: AuditLogCursor | null,
  limit: number = AUDIT_LOG_PAGE_SIZE,
  deps: AuditLogDeps = {},
): Promise<AuditLogPage> {
  authorize(ctx, "read", AUDIT_LOG_RESOURCE);
  return run(ctx, deps, async (tx) => {
    const tz = await tenantTimeZone(tx, ctx.tenantId);
    const from = localMidnightUtc(filters.from, tz).toISOString();
    const toExclusive = localMidnightUtc(addDays(filters.to, 1), tz).toISOString();
    const parts = [
      sql`a.tenant_id = ${ctx.tenantId}::uuid`,
      sql`a.occurred_at >= ${from}::timestamptz`,
      sql`a.occurred_at < ${toExclusive}::timestamptz`,
    ];
    if (filters.userId) parts.push(sql`a.actor_type = 'user' and a.actor_user_id = ${filters.userId}::uuid`);
    if (filters.action) parts.push(sql`a.action = ${filters.action}`);
    if (filters.branchId) parts.push(sql`a.branch_id = ${filters.branchId}::uuid`);
    if (cursor) parts.push(sql`(a.occurred_at, a.id) < (${cursor.occurredAt}::timestamptz, ${cursor.id}::bigint)`);
    const found = (await tx.execute(sql`
      select a.id::text as id,
             to_char(a.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as occurred_at,
             to_char(a.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as occurred_at_key,
             a.actor_type, a.actor_user_id, u.full_name as actor_name,
             a.action, a.entity_type, a.entity_id, a.branch_id, b.name as branch_name, a.data, s.support_code
        from audit_log a
        left join app_user u on u.tenant_id = a.tenant_id and u.id = a.actor_user_id
        left join branch b on b.tenant_id = a.tenant_id and b.id = a.branch_id
        left join support_access s on a.entity_type = 'support_access' and s.tenant_id = a.tenant_id and s.id::text = a.entity_id
       where ${sql.join(parts, sql` and `)}
       order by a.occurred_at desc, a.id desc
       limit ${limit + 1}`)) as unknown as RowDb[];
    const shown = found.slice(0, limit);
    const last = shown[shown.length - 1];
    const page: AuditLogPage = {
      rows: shown.map((r) => toRow(ctx, r)),
      nextCursor: found.length > limit && last ? { occurredAt: last.occurred_at_key, id: last.id } : null,
    };
    await auditPageView(tx, deps.request, {
      action: "audit_log.viewed",
      entityType: "tenant",
      entityId: ctx.tenantId,
      branchId: null,
      metadata: viewedMetadata(filters, cursor !== null),
    });
    return page;
  });
}

/** Staff logins for the user filter (names of the center's own staff). Owner only. */
export async function listAuditUsers(ctx: PermissionContext, deps: AuditLogDeps = {}): Promise<AuditUserOption[]> {
  authorize(ctx, "read", AUDIT_LOG_RESOURCE);
  return run(ctx, deps, async (tx) => {
    const rows = (await tx.execute(sql`
      select id, full_name from app_user where tenant_id = ${ctx.tenantId}::uuid order by full_name, id`)) as unknown as {
      id: string;
      full_name: string;
    }[];
    return rows.map((r) => ({ id: r.id, name: r.full_name }));
  });
}
