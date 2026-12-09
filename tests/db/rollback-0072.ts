/**
 * Rolling back a migration older than 0072 inside a test: 0072 (commission statements, #153)
 * replaces audit_log_action_check and app_audit_action_category (0070's plus the
 * commission_statement family), commission_statement_guard and commission_line_guard, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * commission_statement.* audit entries exist, so they are cleared first (owner role, inside the
 * test's rolled-back transaction), and restores 0070's definitions. Journal idx 63, after 0070.
 * 0073 (stored overdue state, #257; tests/db/rollback-0073.ts, idx 64) is newer, so ROLLBACK_0072
 * runs ROLLBACK_0073 first and REAPPLY_0072 re-applies UP_0073 after UP_0072 (the two touch
 * disjoint objects, so DOWN_0072 / UP_0072 also work on their own with 0073 applied).
 * tests/db/rollback-0070.ts folds it in (ROLLBACK_0070 runs ROLLBACK_0072 before 0070's own
 * rollback, REAPPLY_0070 re-applies REAPPLY_0072 after UP_0070), and
 * ROLLBACK_0068 / REAPPLY_0068 use those, so every older chain (ROLLBACK_0067, ROLLBACK_0064,
 * ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060, ROLLBACK_0059 and older) rolls 0072 back
 * first and re-applies it last. A test that runs an older down script on its own (DOWN_0070,
 * DOWN_0068, ...) runs ROLLBACK_0072 first and REAPPLY_0072 last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0073, UP_0073 } from "./rollback-0073";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0072 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'commission\\_statement.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0072 = readFileSync(path.join(DIR, "down", "0072_commission_statements.sql"), "utf8");
export const UP_0072 = readFileSync(path.join(DIR, "0072_commission_statements.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0073, then 0072 (statement entries cleared, then its down script). */
export const ROLLBACK_0072 = `${ROLLBACK_0073}\n${CLEAR_0072}\n${DOWN_0072}`;
/** Back after ROLLBACK_0072: 0072, then 0073. */
export const REAPPLY_0072 = `${UP_0072}\n${UP_0073}`;
