/**
 * Rolling back an older migration inside a test: 0097 (pay statement review, approval and export,
 * #143; first numbered 0095: app_pay_approve_statements, the rate-pick check in
 * pay_statement_guard and the pay_statement.approved / .adjustment_added / .adjustment_removed /
 * .exported audit actions) is journal idx 80, after 0096_message_log (#131). 0099 (pay and
 * commission report, #170; tests/db/rollback-0099.ts, idx 81) is newer and sets the audit action
 * list and category on top of 0097's, so ROLLBACK_0097 runs ROLLBACK_0099 first and REAPPLY_0097
 * (= UP_0097 + REAPPLY_0099) re-applies it last (DOWN_0097 and UP_0097 are 0097's own files only).
 * Every older chain rolls them back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0096 (tests/db/rollback-0096.ts, #131) runs ROLLBACK_0097 first and REAPPLY_0096
 * (= UP_0096 + REAPPLY_0097) re-applies it last, and every older chain goes through them
 * (ROLLBACK_0094 runs ROLLBACK_0096 first, and so on). 0097 changes no table. Its down script
 * restores 0087's pay_statement_guard, 0096's audit action list and 0093's
 * app_audit_action_category (unchanged by 0094 and 0096) verbatim and refuses while entries of its
 * four actions exist, so CLEAR_0097 removes them first (owner role, inside the test's rolled-back
 * transaction). A test that runs an older down script on its own while 0097 is applied calls
 * dropAuditRowsOutside() (tests/db/audit-rollback.ts) with that script, which removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0099, ROLLBACK_0099 } from "./rollback-0099";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0097 = [
  "pay_statement.approved",
  "pay_statement.adjustment_added",
  "pay_statement.adjustment_removed",
  "pay_statement.exported",
] as const;
export const CLEAR_0097 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0097.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0097 = readFileSync(path.join(DIR, "down", "0097_pay_statement_approve.sql"), "utf8");
export const UP_0097 = readFileSync(path.join(DIR, "0097_pay_statement_approve.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0099 (ROLLBACK_0099), then 0097's entries cleared, then its down script. */
export const ROLLBACK_0097 = `${ROLLBACK_0099}\n${CLEAR_0097}\n${DOWN_0097}`;
/** Back after ROLLBACK_0097 (the cleared entries stay gone; the test's transaction is rolled back): 0097, then 0099. */
export const REAPPLY_0097 = `${UP_0097}\n${REAPPLY_0099}`;
