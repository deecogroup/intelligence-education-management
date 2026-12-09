/**
 * Rolling back an older migration inside a test: 0068 (renewal audit actions, #127) sets the audit
 * action list (0067's, which is 0061's, plus ten renewal actions) and app_audit_action_category,
 * and its down script restores 0067's list (= 0061's) and 0057's category function, so it is rolled
 * back first, as `pnpm db:rollback` would (newest first). Journal idx 61, after 0067. 0070 (finance
 * report audit action, #270; tests/db/rollback-0070.ts, idx 62) is newer and its down script
 * restores 0068's list and function; 0072 (commission statements, #153; idx 63), 0073 (stored overdue state, #257; idx 64),
 * 0075 (sales targets, #150; idx 65) and 0077 (students report, #169; idx 66) are newer still and ROLLBACK_0070 rolls them back first. So ROLLBACK_0068 runs
 * ROLLBACK_0070 (0077, 0075, 0073, 0072, then 0070) first
 * and REAPPLY_0068 re-applies REAPPLY_0070 (0070, 0072, 0073, 0075, then 0077) after UP_0068. ROLLBACK_0067 (tests/db/rollback-0067.ts) runs ROLLBACK_0068 first and
 * REAPPLY_0067 re-applies REAPPLY_0068 last; ROLLBACK_0064 runs ROLLBACK_0067, ROLLBACK_0063 runs
 * ROLLBACK_0064 and ROLLBACK_0061 runs ROLLBACK_0063, so every older chain rolls it back too. Its
 * down script refuses while renewal audit entries exist, so they are cleared first (owner role,
 * inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0070, ROLLBACK_0070 } from "./rollback-0070";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0068 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'renewal.%' OR action LIKE 'renewal\\_rule.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0068 = readFileSync(path.join(DIR, "down", "0068_renewal_audit.sql"), "utf8");
export const UP_0068 = readFileSync(path.join(DIR, "0068_renewal_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0077, 0075, 0073, 0072 and 0070 (entries cleared), then 0068 (renewal entries cleared). */
export const ROLLBACK_0068 = `${ROLLBACK_0070}\n${CLEAR_0068}\n${DOWN_0068}`;
/** Back after ROLLBACK_0068: 0068, 0070, 0072, 0073, 0075, then 0077. */
export const REAPPLY_0068 = `${UP_0068}\n${REAPPLY_0070}`;
