/**
 * Rolling back a migration older than 0072 inside a test: 0072 (commission statements, #153)
 * replaces audit_log_action_check and app_audit_action_category (0070's plus the
 * commission_statement family), commission_statement_guard and commission_line_guard, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * commission_statement.* audit entries exist, so they are cleared first (owner role, inside the
 * test's rolled-back transaction), and restores 0070's definitions. Journal idx 63, after 0070.
 * 0073 (stored overdue state, #257; tests/db/rollback-0073.ts, idx 64) and 0075 (sales targets,
 * #150; tests/db/rollback-0075.ts, idx 65) and 0077 (students report, #169;
 * tests/db/rollback-0077.ts, idx 66) are newer. 0075 rebuilds the audit action list and
 * app_audit_action_category as the union with its own actions and its down script restores
 * 0072's; 0077 does the same on top of 0075's and its down script restores 0075's; 0073 touches
 * objects disjoint from 0072's. So ROLLBACK_0072 runs ROLLBACK_0073 first (which rolls 0077, then
 * 0075, back before 0073), then 0072's own rollback, and REAPPLY_0072 re-applies UP_0072, then
 * REAPPLY_0073 (0073, 0075, then 0077). tests/db/rollback-0070.ts folds these in
 * (ROLLBACK_0070 runs ROLLBACK_0072 before 0070's own rollback, REAPPLY_0070 re-applies
 * REAPPLY_0072 after UP_0070), and ROLLBACK_0068 / REAPPLY_0068 use those, so every older chain
 * (ROLLBACK_0067, ROLLBACK_0064, ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060, ROLLBACK_0059
 * and older) rolls 0077, 0075, 0073 and 0072 back first and re-applies them last. DOWN_0072 and
 * UP_0072 are 0072's own files only: a test that runs them on their own runs ROLLBACK_0075 (0077,
 * then 0075) before and REAPPLY_0075 (0075, then 0077) after (0073 may stay applied). A test that runs an older down script on its own
 * (DOWN_0070, DOWN_0068, ...) runs ROLLBACK_0072 first and REAPPLY_0072 last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0073, ROLLBACK_0073 } from "./rollback-0073";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0072 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'commission\\_statement.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0072 = readFileSync(path.join(DIR, "down", "0072_commission_statements.sql"), "utf8");
export const UP_0072 = readFileSync(path.join(DIR, "0072_commission_statements.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0077, 0075 and 0073 (ROLLBACK_0073), then 0072 (statement entries cleared, then its down script). */
export const ROLLBACK_0072 = `${ROLLBACK_0073}
${CLEAR_0072}
${DOWN_0072}`;
/** Back after ROLLBACK_0072: 0072, then 0073, 0075 and 0077 (REAPPLY_0073). */
export const REAPPLY_0072 = `${UP_0072}
${REAPPLY_0073}`;
