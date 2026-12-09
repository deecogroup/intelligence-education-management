/**
 * Rolling back an older migration inside a test: 0089 (pay rate pick and the pay_rate.* audit
 * actions, #141) is the newest migration (journal idx 74, after 0087_pay_and_waiting_lists), so
 * every older chain rolls it back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0087 (tests/db/rollback-0087.ts) runs ROLLBACK_0089 first and REAPPLY_0087 re-applies
 * REAPPLY_0089 last, and every older chain goes through ROLLBACK_0087 / REAPPLY_0087. 0089
 * changes no table; app_pay_rate_pick returns the pay_rate row type, so 0087's down script cannot
 * drop pay_rate while it exists. Its down script restores 0082's audit action list and
 * app_audit_action_category verbatim and refuses while pay_rate.* audit entries exist, so
 * CLEAR_0089 removes them first (owner role, inside the test's rolled-back transaction). A test
 * that runs an older down script on its own while 0089 is applied calls dropAuditRowsOutside()
 * (tests/db/audit-rollback.ts) with that script, which removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0089 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted');`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0089 = readFileSync(path.join(DIR, "down", "0089_pay_rate_pick.sql"), "utf8");
export const UP_0089 = readFileSync(path.join(DIR, "0089_pay_rate_pick.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0089 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0089 = `${CLEAR_0089}\n${DOWN_0089}`;
/** Back after ROLLBACK_0089 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0089 = UP_0089;
