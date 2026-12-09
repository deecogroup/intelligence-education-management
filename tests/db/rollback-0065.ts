/**
 * Rolling back an older migration inside a test: 0065 (renewal audit actions, #127) sets the audit
 * action list (0063's plus ten renewal actions) and app_audit_action_category, and its down script
 * restores 0063's list (= 0061's) and 0057's category function, so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). It is the newest migration: ROLLBACK_0064
 * (tests/db/rollback-0064.ts) runs ROLLBACK_0065 first, ROLLBACK_0063 runs ROLLBACK_0064 and
 * ROLLBACK_0061 runs ROLLBACK_0063, so every older chain rolls it back too. Its down script refuses while renewal audit entries exist, so they are cleared first (owner
 * role, inside the test's rolled-back transaction). A test that re-applies UP_0061 re-applies
 * UP_0065 after it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0065 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'renewal.%' OR action LIKE 'renewal\\_rule.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0065 = readFileSync(path.join(DIR, "down", "0065_renewal_audit.sql"), "utf8");
export const UP_0065 = readFileSync(path.join(DIR, "0065_renewal_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Clear the entries and run 0065's down script. */
export const ROLLBACK_0065 = `${CLEAR_0065}\n${DOWN_0065}`;
