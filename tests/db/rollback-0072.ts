/**
 * Rolling back a migration older than 0072 inside a test: 0072 (commission statements, #153)
 * replaces audit_log_action_check and app_audit_action_category (0070's plus the
 * commission_statement family), commission_statement_guard and commission_line_guard, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * commission_statement.* audit entries exist, so they are cleared first (owner role, inside the
 * test's rolled-back transaction), and restores 0070's definitions. Journal idx 63, after 0070.
 * 0075 (sales targets, #150; tests/db/rollback-0075.ts, idx 64) is newer and rebuilds the list
 * and the function as the union with its own actions; its down script restores 0072's. So
 * ROLLBACK_0072 runs ROLLBACK_0075 first, then 0072's own rollback, and REAPPLY_0072 re-applies
 * UP_0072, then UP_0075. tests/db/rollback-0070.ts folds these in (ROLLBACK_0070 runs
 * ROLLBACK_0072 before 0070's own rollback, REAPPLY_0070 re-applies REAPPLY_0072 after UP_0070),
 * and ROLLBACK_0068 / REAPPLY_0068 use those, so every older chain (ROLLBACK_0067, ROLLBACK_0064,
 * ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060, ROLLBACK_0059 and older) rolls 0075 and 0072
 * back first and re-applies them last. DOWN_0072 and UP_0072 are 0072's own files only: a test
 * that runs them on their own runs ROLLBACK_0075 before and UP_0075 after.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0075, UP_0075 } from "./rollback-0075";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0072 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'commission\\_statement.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0072 = readFileSync(path.join(DIR, "down", "0072_commission_statements.sql"), "utf8");
export const UP_0072 = readFileSync(path.join(DIR, "0072_commission_statements.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0075 (entries cleared), then 0072 (statement entries cleared). */
export const ROLLBACK_0072 = `${ROLLBACK_0075}\n${CLEAR_0072}\n${DOWN_0072}`;
/** Back after ROLLBACK_0072: 0072, then 0075. */
export const REAPPLY_0072 = `${UP_0072}\n${UP_0075}`;
