/**
 * Rolling back an older migration inside a test: 0079 (promotion setup, #110) sets the audit
 * action list (0077's plus promotion.*), app_audit_action_category (0077's plus the `promotion`
 * family) and app_can_read_audit_category (0034's plus that family), and adds the fee-check
 * triggers on the promotion tables, so it is rolled back first, as `pnpm db:rollback` would
 * (newest first). Journal idx 67, after 0077_student_leaving; its down script restores 0077's
 * list and function and 0034's read rule verbatim: ROLLBACK_0077 (tests/db/rollback-0077.ts) runs
 * ROLLBACK_0079 first and REAPPLY_0077 re-applies REAPPLY_0079 after UP_0077; ROLLBACK_0075 /
 * REAPPLY_0075 use those, and so every older chain. 0081 (price decisions with promotions, #111;
 * tests/db/rollback-0081.ts, idx 68) is newer: ROLLBACK_0079 runs ROLLBACK_0081 first and
 * REAPPLY_0079 re-applies UP_0081 after UP_0079. DOWN_0079 and UP_0079 are 0079's own files only
 * (0081 does not depend on 0079, so a test may run them on their own). Its down script refuses
 * while promotion audit entries exist, so they are cleared first (owner role, inside the test's
 * rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0081, UP_0081 } from "./rollback-0081";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0079 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'promotion.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0079 = readFileSync(path.join(DIR, "down", "0079_promotions.sql"), "utf8");
export const UP_0079 = readFileSync(path.join(DIR, "0079_promotions.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0081, then 0079 (promotion entries cleared, then its down script). */
export const ROLLBACK_0079 = `${ROLLBACK_0081}\n${CLEAR_0079}\n${DOWN_0079}`;
/** Back after ROLLBACK_0079: 0079, then 0081. */
export const REAPPLY_0079 = `${UP_0079}\n${UP_0081}`;
