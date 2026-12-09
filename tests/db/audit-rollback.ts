// Helper for the migration-rollback tests (down/<n>.sql run, then up again, inside one rolled-back
// transaction). A down script restores an OLDER audit_log_action_check, which fails if audit_log
// holds a row whose action only a LATER migration allows. Other DB test files commit such rows
// (portal.link_sign_in, auth.*, permission.denied, ...) and the suite order is not a contract, so
// the rollback test must not depend on what ran before it.
import type postgres from "postgres";

/** The actions a down script's audit_log_action_check allows (empty when it does not restore one). */
export function actionsRestoredBy(downSql: string): string[] {
  const m = /ADD CONSTRAINT "audit_log_action_check" CHECK \([^)]*? in \(([^)]*)\)\)/i.exec(downSql);
  if (!m) {
    // A script that re-adds the constraint but whose list we cannot parse must not be read as "restores nothing".
    if (/ADD CONSTRAINT "audit_log_action_check"/i.test(downSql)) {
      throw new Error("down script adds audit_log_action_check but its action list could not be parsed");
    }
    return [];
  }
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
}

/**
 * Delete, inside the caller's (rolled-back) transaction, the audit_log rows the restored list does
 * not allow. Production protection is untouched: FORCE RLS is lifted and put back in the same
 * transaction, which is rolled back by the caller.
 */
export async function dropAuditRowsOutside(tx: postgres.TransactionSql, downSql: string | string[]): Promise<void> {
  // A chain of down scripts (newest first): a row must be allowed by every list the chain restores.
  const lists = (Array.isArray(downSql) ? downSql : [downSql]).map(actionsRestoredBy).filter((l) => l.length > 0);
  if (lists.length === 0) return; // these downs leave the action list alone
  const restored = lists.reduce((a, l) => a.filter((x) => l.includes(x)));
  if (restored.length === 0) throw new Error("no action is allowed by every restored list");
  await tx`alter table audit_log no force row level security`;
  await tx`delete from audit_log where action <> all(${restored}::text[])`;
  await tx`alter table audit_log force row level security`;
}
