// Helper for the migration-rollback tests (down/<n>.sql run, then up again, inside one rolled-back
// transaction). A down script restores an OLDER audit_log_action_check, which fails if audit_log
// holds a row whose action only a LATER migration allows. Other DB test files commit such rows
// (portal.link_sign_in, auth.*, permission.denied, ...) and the suite order is not a contract, so
// the rollback test must not depend on what ran before it.
import type postgres from "postgres";

/** The actions a down script's audit_log_action_check allows (empty when it does not restore one). */
export function actionsRestoredBy(downSql: string): string[] {
  const m = /ADD CONSTRAINT "audit_log_action_check" CHECK \([^)]*? in \(([^)]*)\)\)/i.exec(downSql);
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : [];
}

/**
 * Delete, inside the caller's (rolled-back) transaction, the audit_log rows the restored list does
 * not allow. Production protection is untouched: FORCE RLS is lifted and put back in the same
 * transaction, which is rolled back by the caller. Rows with actions in `keep` stay, so a test can
 * still prove that the down script refuses them.
 */
export async function dropAuditRowsOutside(
  tx: postgres.TransactionSql,
  downSql: string | string[],
  { keep = [], alsoDrop = [] }: { keep?: string[]; alsoDrop?: string[] } = {},
): Promise<void> {
  // `alsoDrop`: actions the restored list still allows but that a LATER down script in the same chain
  // refuses (e.g. 0045 refuses message.send_unknown, which 0033's list contains).
  // A chain of down scripts (newest first): a row must be allowed by every list the chain restores.
  const lists = (Array.isArray(downSql) ? downSql : [downSql]).map(actionsRestoredBy).filter((l) => l.length > 0);
  const restored = lists.length === 0 ? [] : lists.reduce((a, l) => a.filter((x) => l.includes(x)));
  if (lists.length > 0 && restored.length === 0) throw new Error("no action is allowed by every restored list");
  const allowed = [...restored, ...keep].filter((a) => !alsoDrop.includes(a));
  if (restored.length === 0 && alsoDrop.length === 0) return; // this down leaves the action list alone
  await tx`alter table audit_log no force row level security`;
  if (restored.length === 0) await tx`delete from audit_log where action = any(${alsoDrop}::text[])`;
  else await tx`delete from audit_log where action <> all(${allowed}::text[])`;
  await tx`alter table audit_log force row level security`;
}
