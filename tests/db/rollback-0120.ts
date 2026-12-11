/**
 * Rolling back an older migration inside a test: 0120 (moving a student to another class, #144:
 * class_enrolment.moved_from_id with its key, index and CHECK, class_enrolment_move_guard and the
 * class.student_moved audit action; journal idx 95, after 0119_portal_payments, #132). 0121
 * (active-student usage counts, #182; tests/db/rollback-0121.ts) is newer, so ROLLBACK_0120 runs
 * ROLLBACK_0121 first and REAPPLY_0120 (= UP_0120 + REAPPLY_0121) re-applies it last, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0119 (tests/db/rollback-0119.ts) runs
 * ROLLBACK_0120 first and REAPPLY_0119 (= UP_0119 + REAPPLY_0120) re-applies it last, and every
 * older chain goes through them. Its down script refuses while class.student_moved audit entries
 * exist, so CLEAR_0120 removes them first (owner role, inside the test's rolled-back transaction);
 * the links go with the column.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0121, ROLLBACK_0121 } from "./rollback-0121";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0120 = ["class.student_moved"] as const;
export const CLEAR_0120 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0120.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0120 = readFileSync(path.join(DIR, "down", "0120_class_move.sql"), "utf8");
export const UP_0120 = readFileSync(path.join(DIR, "0120_class_move.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0121 (ROLLBACK_0121), then 0120's audit entries cleared and its down script. */
export const ROLLBACK_0120 = `${ROLLBACK_0121}\n${CLEAR_0120}\n${DOWN_0120}`;
/** Back after ROLLBACK_0120: 0120, then 0121 (the cleared entries and the links stay gone; the test's transaction is rolled back). */
export const REAPPLY_0120 = `${UP_0120}\n${REAPPLY_0121}`;
