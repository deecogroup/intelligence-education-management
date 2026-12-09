/**
 * Rolling back a migration older than 0072 inside a test: 0072 (commission statements, #153)
 * replaces audit_log_action_check and app_audit_action_category (0070's plus the
 * commission_statement family), commission_statement_guard and commission_line_guard, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * commission_statement.* audit entries exist, so they are cleared first (owner role, inside the
 * test's rolled-back transaction), and restores 0070's definitions. Journal idx 63, after 0070.
 * 0074 (student_leaving and the students report audit actions, #169; tests/db/rollback-0074.ts,
 * idx 64) is newer and its down script restores 0072's list and function, so ROLLBACK_0072 runs
 * ROLLBACK_0074 first and REAPPLY_0072 re-applies UP_0074 after UP_0072. tests/db/rollback-0070.ts
 * folds them in (ROLLBACK_0070 runs ROLLBACK_0072 before 0070's own rollback, REAPPLY_0070
 * re-applies REAPPLY_0072 after UP_0070), and ROLLBACK_0068 / REAPPLY_0068 use those, so every
 * older chain (ROLLBACK_0067, ROLLBACK_0064, ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060,
 * ROLLBACK_0059 and older) rolls 0074 and 0072 back first and re-applies them last. DOWN_0072 and
 * UP_0072 are 0072's own files only: a test that runs them on their own runs ROLLBACK_0074 before
 * and UP_0074 after.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0074, UP_0074 } from "./rollback-0074";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0072 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'commission\\_statement.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0072 = readFileSync(path.join(DIR, "down", "0072_commission_statements.sql"), "utf8");
export const UP_0072 = readFileSync(path.join(DIR, "0072_commission_statements.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0074 (students report entries cleared), then 0072 (statement entries cleared). */
export const ROLLBACK_0072 = `${ROLLBACK_0074}\n${CLEAR_0072}\n${DOWN_0072}`;
/** Back after ROLLBACK_0072: 0072, then 0074. */
export const REAPPLY_0072 = `${UP_0072}\n${UP_0074}`;
