/**
 * Rolling back a migration older than 0069 inside a test: 0069 (commission statements, #153)
 * replaces audit_log_action_check and app_audit_action_category (0068's plus the
 * commission_statement family), commission_statement_guard and commission_line_guard, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * commission_statement.* audit entries exist, so they are cleared first (owner role, inside the
 * test's rolled-back transaction), and restores 0068's definitions. It is the newest migration
 * (journal idx 62, after 0068): tests/db/rollback-0068.ts folds it in (ROLLBACK_0068 runs
 * CLEAR_0069 and ROLLBACK_0069 before 0068's down, REAPPLY_0068 re-applies UP_0069 after UP_0068),
 * and ROLLBACK_0067 / REAPPLY_0067 and ROLLBACK_0064 / REAPPLY_0064 use those, so every older chain
 * (ROLLBACK_0063, ROLLBACK_0061, DOWN_0060 / UP_0060, ROLLBACK_0059 and older) rolls 0069 back
 * first and re-applies it last. A test that runs an older down script on its own (DOWN_0068,
 * DOWN_0061, ...) runs CLEAR_0069 and DOWN_0069 first and UP_0069 last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0069 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'commission\\_statement.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0069 = readFileSync(path.join(DIR, "down", "0069_commission_statements.sql"), "utf8");
export const UP_0069 = readFileSync(path.join(DIR, "0069_commission_statements.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0069 is the newest migration: its down script alone (refuses while statement entries exist). */
export const ROLLBACK_0069 = DOWN_0069;
