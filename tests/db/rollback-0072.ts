/**
 * Rolling back a migration older than 0072 inside a test: 0072 (commission statements, #153)
 * replaces audit_log_action_check and app_audit_action_category (0070's plus the
 * commission_statement family), commission_statement_guard and commission_line_guard, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * commission_statement.* audit entries exist, so they are cleared first (owner role, inside the
 * test's rolled-back transaction), and restores 0070's definitions. It is the newest migration
 * (journal idx 63, after 0070): tests/db/rollback-0070.ts folds it in (ROLLBACK_0070 runs
 * ROLLBACK_0072 before 0070's own rollback, REAPPLY_0070 re-applies UP_0072 after UP_0070), and
 * ROLLBACK_0068 / REAPPLY_0068 use those, so every older chain (ROLLBACK_0067, ROLLBACK_0064,
 * ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060, ROLLBACK_0059 and older) rolls 0072 back
 * first and re-applies it last. A test that runs an older down script on its own (DOWN_0070,
 * DOWN_0068, ...) runs ROLLBACK_0072 first and UP_0072 last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0072 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'commission\\_statement.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0072 = readFileSync(path.join(DIR, "down", "0072_commission_statements.sql"), "utf8");
export const UP_0072 = readFileSync(path.join(DIR, "0072_commission_statements.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0072 is the newest migration (statement entries cleared, then its down script). */
export const ROLLBACK_0072 = `${CLEAR_0072}\n${DOWN_0072}`;
