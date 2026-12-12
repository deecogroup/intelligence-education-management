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
 * Every action list restored by a script or a concatenated chain of scripts (ROLLBACK_xxxx constants
 * join several down scripts, newest first), one list per ADD CONSTRAINT.
 */
export function restoredLists(sql: string): string[][] {
  const lists = [...sql.matchAll(/ADD CONSTRAINT "audit_log_action_check" CHECK \([^)]*? in \(([^)]*)\)\)/gi)].map((m) =>
    [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]),
  );
  const adds = sql.match(/ADD CONSTRAINT "audit_log_action_check"/gi)?.length ?? 0;
  if (adds !== lists.length) {
    throw new Error("down script adds audit_log_action_check but its action list could not be parsed");
  }
  return lists;
}

/**
 * Delete, inside the caller's (rolled-back) transaction, the audit_log rows the restored list does
 * not allow. Production protection is untouched: FORCE RLS is lifted and put back in the same
 * transaction, which is rolled back by the caller.
 */
export async function dropAuditRowsOutside(tx: postgres.TransactionSql, downSql: string | string[]): Promise<void> {
  // A chain of down scripts (newest first): a row must be allowed by every list the chain restores.
  const lists = (Array.isArray(downSql) ? downSql : [downSql]).flatMap(restoredLists).filter((l) => l.length > 0);
  if (lists.length === 0) return; // these downs leave the action list alone
  const restored = lists.reduce((a, l) => a.filter((x) => l.includes(x)));
  if (restored.length === 0) throw new Error("no action is allowed by every restored list");
  await tx`alter table audit_log no force row level security`;
  await tx`delete from audit_log where action <> all(${restored}::text[])`;
  await tx`alter table audit_log force row level security`;
}

/**
 * The same for message rows. The down scripts of 0033, 0037, 0045, 0094 and 0096 refuse while a message
 * uses something they take away (error codes internal_error / send_unknown / rate_limited /
 * value_missing, status forwarded / cancelled, retried_at, message_type trial_confirmation; 0141: an approval
 * decision), and other
 * DB test files commit such messages. Delete them, and the link tokens that point at them, inside the
 * caller's rolled-back transaction (FORCE RLS and the token guard are lifted for it only).
 */
export async function dropMessagesRefusedByRollback(tx: postgres.TransactionSql): Promise<void> {
  await tx`alter table message no force row level security`;
  await tx`alter table portal_link_token no force row level security`;
  await tx`alter table portal_link_token disable trigger portal_link_token_guard`;
  const where = tx`status in ('forwarded', 'cancelled')
    or last_error_code in ('internal_error', 'send_unknown', 'rate_limited', 'value_missing')
    or retried_at is not null or message_type = 'trial_confirmation' or approval_decision is not null`;
  await tx`delete from portal_link_token where message_id in (select id from message where ${where})`;
  await tx`delete from message where ${where}`;
  await tx`alter table portal_link_token enable trigger portal_link_token_guard`;
  await tx`alter table portal_link_token force row level security`;
  await tx`alter table message force row level security`;
}
