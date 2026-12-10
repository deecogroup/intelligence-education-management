/**
 * Rolling back an older migration inside a test: 0120 (moving a student to another class, #144:
 * class_enrolment.moved_from_id with its key, index and CHECK, class_enrolment_move_guard and the
 * class.student_moved audit action) is the newest migration (journal idx 94, after
 * 0118_staff_invitations, #77), so every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0118 (tests/db/rollback-0118.ts) runs ROLLBACK_0120 first and
 * REAPPLY_0118 (= UP_0118 + REAPPLY_0120) re-applies it last. Its down script refuses while
 * class.student_moved audit entries exist, so CLEAR_0120 removes them first (owner role, inside
 * the test's rolled-back transaction); the links go with the column.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0120 = ["class.student_moved"] as const;
export const CLEAR_0120 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0120.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0120 = readFileSync(path.join(DIR, "down", "0120_class_move.sql"), "utf8");
export const UP_0120 = readFileSync(path.join(DIR, "0120_class_move.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0120 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0120 = `${CLEAR_0120}\n${DOWN_0120}`;
/** Back after ROLLBACK_0120 (the cleared entries and the links stay gone; the test's transaction is rolled back). */
export const REAPPLY_0120 = UP_0120;
