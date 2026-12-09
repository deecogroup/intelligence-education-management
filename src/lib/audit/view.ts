// No "server-only" marker and no next/* import: the pure half of the page-view audit, used by
// services and unit tests. The request-aware half is ./page-view.ts.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { writeAudit, type AuditEntry, type AuditRequest } from "./write";

/**
 * Where a page render came from, from `beginPageView()`. `serverAction: true` marks a render
 * that may be the refresh after a Server Action (the page re-rendered because a write
 * revalidated it). The header that says so is client-controlled, so the flag alone never skips
 * an entry: see `auditPageView()`. Absent means an ordinary render.
 */
export type PageViewRequest = AuditRequest & { serverAction?: boolean };

/** How long an earlier view entry of the same actor and record excuses a Server Action re-render. */
export const VIEW_REFRESH_WINDOW_MINUTES = 30;

/**
 * Has the signed-in actor of this transaction already viewed this very record (same action, same
 * entity type and id; a list view's entity is its branch or tenant) inside the window? Read under
 * the caller's RLS, so it sees only what the actor may read: an entry the actor cannot read back
 * is not found and the caller records again, which only ever over-logs. Uses
 * `audit_log_tenant_entity_idx` (tenant, entity_type, entity_id); the rows of one record are few.
 */
async function viewedRecently(tx: Tx, entry: Omit<AuditEntry, "request">): Promise<boolean> {
  const entityId = entry.entityId ?? null;
  const rows = (await tx.execute(sql`
    select 1 from audit_log
     where entity_type = ${entry.entityType}
       and ${entityId === null ? sql`entity_id is null` : sql`entity_id = ${entityId}`}
       and action = ${entry.action}
       and actor_user_id = app_current_user_id()
       and occurred_at > now() - make_interval(mins => ${VIEW_REFRESH_WINDOW_MINUTES})
     limit 1`)) as unknown as unknown[];
  return rows.length > 0;
}

/**
 * Writes a view entry (`*.viewed`, `*.list_viewed`) inside the page's transaction. Every page
 * and service that audits a view goes through here, so the rule "one entry per real view" lives
 * in one place (issue #314). A render inside a Server Action request is a refresh after a write,
 * not a view, and is skipped only when the same actor already viewed the same record within
 * `VIEW_REFRESH_WINDOW_MINUTES`. A forged `next-action` header, or an action whose request URL
 * points at a record the user never opened, finds no earlier entry and is logged.
 */
export async function auditPageView(tx: Tx, view: PageViewRequest | undefined, entry: Omit<AuditEntry, "request">): Promise<void> {
  if (view?.serverAction === true && (await viewedRecently(tx, entry))) return;
  await writeAudit(tx, {
    ...entry,
    request: view ? { ip: view.ip, userAgent: view.userAgent, requestId: view.requestId } : undefined,
  });
}
