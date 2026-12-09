// No "server-only" marker and no next/* import: the pure half of the page-view audit, used by
// services and unit tests. The request-aware half is ./page-view.ts.
import type { Tx } from "@/db";
import { writeAudit, type AuditEntry, type AuditRequest } from "./write";

/**
 * Where a page render came from, from `beginPageView()`. `record: false` marks a render that
 * is the refresh after a Server Action (the page re-rendered because a write revalidated it):
 * that is not a new view, so the view entry is skipped. Absent `record` means record.
 */
export type PageViewRequest = AuditRequest & { record?: boolean };

/**
 * Writes a view entry (`*.viewed`, `*.list_viewed`) inside the page's transaction, unless the
 * render is a Server Action refresh. Every page and service that audits a view goes through
 * here, so the rule "one entry per real view" lives in one place (issue #314).
 */
export async function auditPageView(tx: Tx, view: PageViewRequest | undefined, entry: Omit<AuditEntry, "request">): Promise<void> {
  if (view?.record === false) return;
  await writeAudit(tx, {
    ...entry,
    request: view ? { ip: view.ip, userAgent: view.userAgent, requestId: view.requestId } : undefined,
  });
}
