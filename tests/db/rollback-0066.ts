/**
 * Rolling back a migration older than 0066 inside a test: 0066 (commission statements, #153)
 * replaces audit_log_action_check (0061's list plus the commission_statement family),
 * app_audit_action_category and commission_statement_guard, so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Its down script refuses while commission_statement.*
 * audit entries exist, so they are cleared first (owner role, inside the test's rolled-back
 * transaction): ROLLBACK_0064 (tests/db/rollback-0064.ts) runs CLEAR_0066 and DOWN_0066 before
 * DOWN_0064, and every older chain runs ROLLBACK_0064 (ROLLBACK_0063, ROLLBACK_0061, ...), so it
 * rolls 0066 back too. A test that re-applies UP_0064 (or older) to get back to the state before
 * re-applies UP_0066 last. A test that runs an older down script on its own (DOWN_0061, ...) runs
 * CLEAR_0066 and DOWN_0066 first and UP_0066 last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0066 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'commission\\_statement.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0066 = readFileSync(path.join(DIR, "down", "0066_commission_statements.sql"), "utf8");
export const UP_0066 = readFileSync(path.join(DIR, "0066_commission_statements.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0066 is the newest migration: its down script alone (refuses while statement entries exist). */
export const ROLLBACK_0066 = DOWN_0066;
