/**
 * Rolling back an older migration inside a test: 0079 (promotion setup, #110) sets the audit
 * action list (0077's plus promotion.*), app_audit_action_category (0077's plus the `promotion`
 * family) and app_can_read_audit_category (0034's plus that family), and adds the fee-check
 * triggers on the promotion tables, so it is rolled back before any older one, as `pnpm
 * db:rollback` would (newest first). Journal idx 67, after 0077_student_leaving; its down script
 * restores 0077's list and function and 0034's read rule verbatim. 0082 (make-up credits, #125;
 * tests/db/rollback-0082.ts, idx 68) is newer and rebuilds the list and function as 0079's plus
 * its own, so ROLLBACK_0079 runs ROLLBACK_0082 first (which rolls 0087, #116, 0086, #76, 0085, #133, 0084, #111, and 0083, #290, back
 * before 0082) and REAPPLY_0079 re-applies REAPPLY_0082 (0082, then 0083, 0084, 0085, 0086 and 0087) after UP_0079. DOWN_0079 and UP_0079
 * are 0079's own files only: a test that runs them on their own runs ROLLBACK_0082 before and
 * REAPPLY_0082 after. ROLLBACK_0077 (tests/db/rollback-0077.ts) runs
 * ROLLBACK_0079 first and REAPPLY_0077 re-applies REAPPLY_0079 after UP_0077; ROLLBACK_0075 /
 * REAPPLY_0075 use those, and so every older chain. Its down script
 * refuses while promotion audit entries exist, so they are cleared first (owner role, inside the
 * test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0082, ROLLBACK_0082 } from "./rollback-0082";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0079 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'promotion.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0079 = readFileSync(path.join(DIR, "down", "0079_promotions.sql"), "utf8");
export const UP_0079 = readFileSync(path.join(DIR, "0079_promotions.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0087, 0086, 0085, 0084, 0083 and 0082 (ROLLBACK_0082), then 0079 (promotion entries cleared, then its down script). */
export const ROLLBACK_0079 = `${ROLLBACK_0082}\n${CLEAR_0079}\n${DOWN_0079}`;
/** Back after ROLLBACK_0079: 0079, then 0082, 0083, 0084, 0085, 0086 and 0087 (REAPPLY_0082). */
export const REAPPLY_0079 = `${UP_0079}\n${REAPPLY_0082}`;
