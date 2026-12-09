/**
 * Rolling back an older migration inside a test: 0068 (renewal audit actions, #127) sets the audit
 * action list (0067's, which is 0061's, plus ten renewal actions) and app_audit_action_category,
 * and its down script restores 0067's list (= 0061's) and 0057's category function, so it is rolled
 * back first, as `pnpm db:rollback` would (newest first). Journal idx 61, after 0067; 0071
 * (student_leaving, #169; tests/db/rollback-0071.ts) is newer, so ROLLBACK_0068 runs ROLLBACK_0071
 * first and REAPPLY_0068 re-applies UP_0071 last. DOWN_0068 and UP_0068 are 0068's own files
 * only. ROLLBACK_0067 (tests/db/rollback-0067.ts) runs ROLLBACK_0068 first and REAPPLY_0067
 * re-applies REAPPLY_0068 last; ROLLBACK_0064 runs ROLLBACK_0067, ROLLBACK_0063 runs
 * ROLLBACK_0064 and ROLLBACK_0061 runs ROLLBACK_0063, so every older chain rolls it back too. Its
 * down script refuses while renewal audit entries exist, so they are cleared first (owner role,
 * inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0071, UP_0071 } from "./rollback-0071";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0068 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'renewal.%' OR action LIKE 'renewal\\_rule.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0068 = readFileSync(path.join(DIR, "down", "0068_renewal_audit.sql"), "utf8");
export const UP_0068 = readFileSync(path.join(DIR, "0068_renewal_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0071 (students report entries cleared), then 0068 (renewal entries cleared). */
export const ROLLBACK_0068 = `${ROLLBACK_0071}\n${CLEAR_0068}\n${DOWN_0068}`;
/** Back after ROLLBACK_0068: 0068, then 0071. */
export const REAPPLY_0068 = `${UP_0068}\n${UP_0071}`;
