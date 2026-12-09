/**
 * Rolling back an older migration inside a test: 0068 (renewal audit actions, #127) sets the audit
 * action list (0067's, which is 0061's, plus ten renewal actions) and app_audit_action_category,
 * and its down script restores 0067's list (= 0061's) and 0057's category function, so it is rolled
 * back first, as `pnpm db:rollback` would (newest first). It is the newest migration (journal idx
 * 61, after 0067): ROLLBACK_0067 (tests/db/rollback-0067.ts) runs ROLLBACK_0068 first and
 * REAPPLY_0067 re-applies UP_0068 last; ROLLBACK_0064 runs ROLLBACK_0067, ROLLBACK_0063 runs
 * ROLLBACK_0064 and ROLLBACK_0061 runs ROLLBACK_0063, so every older chain rolls it back too. Its
 * down script refuses while renewal audit entries exist, so they are cleared first (owner role,
 * inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0068 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'renewal.%' OR action LIKE 'renewal\\_rule.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0068 = readFileSync(path.join(DIR, "down", "0068_renewal_audit.sql"), "utf8");
export const UP_0068 = readFileSync(path.join(DIR, "0068_renewal_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Clear the entries and run 0068's down script. */
export const ROLLBACK_0068 = `${CLEAR_0068}\n${DOWN_0068}`;
