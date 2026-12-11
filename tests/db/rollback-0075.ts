/**
 * Rolling back a migration older than 0075 inside a test: 0075 (sales targets, #150) replaces
 * audit_log_action_check and app_audit_action_category (0072's plus the sales_target family) and
 * sales_target_guard, so it is rolled back before any older one, as `pnpm db:rollback` would
 * (newest first). Its down script refuses while sales_target.* audit entries exist, so they are
 * cleared first (owner role, inside the test's rolled-back transaction), and restores 0072's
 * definitions and 0055's guard. 0077 (students report, #169; tests/db/rollback-0077.ts, idx 66)
 * is newer and rebuilds the audit action list and function as 0075's plus its own, so
 * ROLLBACK_0075 runs ROLLBACK_0077 (which rolls 0087, 0086, 0085, 0084, 0083, 0082 and 0079 back first) and
 * REAPPLY_0075 re-applies REAPPLY_0077 (0077, then 0079, 0082, 0083, 0084, 0085, 0086 and 0087) after UP_0075.
 * tests/db/rollback-0073.ts folds these in (ROLLBACK_0073 runs ROLLBACK_0075 before 0073's own
 * rollback, REAPPLY_0073 re-applies REAPPLY_0075 after UP_0073), ROLLBACK_0072 / REAPPLY_0072 use
 * those, and ROLLBACK_0070 / REAPPLY_0070 use those, so every older chain (ROLLBACK_0068,
 * ROLLBACK_0067, ROLLBACK_0064, ... ROLLBACK_0059 and older) rolls 0077 and 0075 back first and
 * re-applies them last. DOWN_0075 and UP_0075 are 0075's own files only: a test that runs them on
 * their own runs ROLLBACK_0077 before and REAPPLY_0077 after. A test that runs an older down script on
 * its own (DOWN_0073, DOWN_0072, DOWN_0070, ...) runs ROLLBACK_0075 first and REAPPLY_0075 last.
 */import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0077, ROLLBACK_0077 } from "./rollback-0077";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0075 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'sales\\_target.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0075 = readFileSync(path.join(DIR, "down", "0075_sales_targets.sql"), "utf8");
export const UP_0075 = readFileSync(path.join(DIR, "0075_sales_targets.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0087, 0086, 0085, 0084, 0083, 0082, 0079 and 0077 (ROLLBACK_0077), then 0075 (target entries cleared, then its down script). */
export const ROLLBACK_0075 = `${ROLLBACK_0077}\n${CLEAR_0075}\n${DOWN_0075}`;
/** Back after ROLLBACK_0075: 0075, then 0077, 0079, 0082, 0083, 0084, 0085, 0086 and 0087 (REAPPLY_0077). */
export const REAPPLY_0075 = `${UP_0075}\n${REAPPLY_0077}`;
