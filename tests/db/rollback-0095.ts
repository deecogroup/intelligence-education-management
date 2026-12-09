/**
 * Rolling back an older migration inside a test: 0095 (pay statement review, approval and export,
 * #143: app_pay_approve_statements, the rate-pick check in pay_statement_guard and the
 * pay_statement.approved / .adjustment_added / .adjustment_removed / .exported audit actions) is
 * the newest migration (journal idx 79, after 0094_trial_booking), so every older chain rolls it
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0094
 * (tests/db/rollback-0094.ts, #154) runs ROLLBACK_0095 first and REAPPLY_0094 re-applies
 * REAPPLY_0095 last, and every older chain goes through them (ROLLBACK_0093 runs ROLLBACK_0094
 * first, and so on). 0095 changes no table. Its down script restores 0087's pay_statement_guard,
 * 0094's audit action list and 0093's app_audit_action_category (unchanged by 0094)
 * verbatim and refuses while entries of its four actions exist, so CLEAR_0095 removes them first
 * (owner role, inside the test's rolled-back transaction). A test that runs an older down script on
 * its own while 0095 is applied calls dropAuditRowsOutside() (tests/db/audit-rollback.ts) with that
 * script, which removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0095 = [
  "pay_statement.approved",
  "pay_statement.adjustment_added",
  "pay_statement.adjustment_removed",
  "pay_statement.exported",
] as const;
export const CLEAR_0095 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0095.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0095 = readFileSync(path.join(DIR, "down", "0095_pay_statement_approve.sql"), "utf8");
export const UP_0095 = readFileSync(path.join(DIR, "0095_pay_statement_approve.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0095 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0095 = `${CLEAR_0095}\n${DOWN_0095}`;
/** Back after ROLLBACK_0095 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0095 = UP_0095;
