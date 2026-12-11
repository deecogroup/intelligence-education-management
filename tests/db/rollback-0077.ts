/**
 * Rolling back an older migration inside a test: 0077 (student_leaving and the students report
 * audit actions, #169) sets the audit action list (0075's plus student_report.*) and
 * app_audit_action_category (0075's plus student_report.* in `tuition`), and adds a trigger on
 * `student`, so it is rolled back before any older one, as `pnpm db:rollback` would (newest
 * first). Journal idx 66, after 0075_sales_targets; its down script restores 0075's list and
 * function verbatim. 0079 (promotion setup, #110; tests/db/rollback-0079.ts, idx 67) is newer
 * and rebuilds the list and function as 0077's plus its own, so ROLLBACK_0077 runs ROLLBACK_0079
 * first (which rolls 0087, 0086, 0085, 0084, 0083 and 0082 back before 0079) and REAPPLY_0077 re-applies REAPPLY_0079
 * (0079, then 0082, 0083, 0084, 0085, 0086 and 0087) after UP_0077. DOWN_0077 and UP_0077 are 0077's own files only: a test that runs them on
 * their own runs ROLLBACK_0079 before and REAPPLY_0079 after.
 * ROLLBACK_0075 (tests/db/rollback-0075.ts) runs ROLLBACK_0077 first
 * and REAPPLY_0075 re-applies UP_0077 after UP_0075; ROLLBACK_0073 / REAPPLY_0073 wrap those,
 * ROLLBACK_0072 / REAPPLY_0072, ROLLBACK_0070 / REAPPLY_0070 and ROLLBACK_0068 / REAPPLY_0068 use
 * those, so every older chain (ROLLBACK_0067, ROLLBACK_0064, ...) rolls it back too. Its down
 * script refuses while students report audit entries exist, so they are cleared first (owner
 * role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0079, ROLLBACK_0079 } from "./rollback-0079";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0077 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'student\\_report.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0077 = readFileSync(path.join(DIR, "down", "0077_student_leaving.sql"), "utf8");
export const UP_0077 = readFileSync(path.join(DIR, "0077_student_leaving.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0087, 0086, 0085, 0084, 0083, 0082 and 0079 (ROLLBACK_0079), then 0077 (students report entries cleared, then its down script). */
export const ROLLBACK_0077 = `${ROLLBACK_0079}\n${CLEAR_0077}\n${DOWN_0077}`;
/** Back after ROLLBACK_0077: 0077, then 0079, 0082, 0083, 0084, 0085, 0086 and 0087 (REAPPLY_0079). */
export const REAPPLY_0077 = `${UP_0077}\n${REAPPLY_0079}`;
