/**
 * Rolling back an older migration inside a test: 0105 (teacher availability, #103:
 * app_teacher_availability_elsewhere, the teacher_availability_reader policy and the
 * availability.saved audit action) is the newest migration (journal idx 84, after
 * 0104_schedule_change, #101), so every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0104 (tests/db/rollback-0104.ts) runs ROLLBACK_0105 first and
 * REAPPLY_0104 (= UP_0104 + REAPPLY_0105) re-applies it last, and every older chain goes through
 * them. 0105 changes no table. Its down script restores 0104's audit action list verbatim and refuses while availability.saved entries
 * exist, so CLEAR_0105 removes them first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0105 = ["availability.saved"] as const;
export const CLEAR_0105 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0105.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0105 = readFileSync(path.join(DIR, "down", "0105_teacher_availability.sql"), "utf8");
export const UP_0105 = readFileSync(path.join(DIR, "0105_teacher_availability.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0105 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0105 = `${CLEAR_0105}\n${DOWN_0105}`;
/** Back after ROLLBACK_0105 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0105 = UP_0105;
