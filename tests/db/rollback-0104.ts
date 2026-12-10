/**
 * Rolling back an older migration inside a test: 0104 (one-off session changes, #101: the
 * schedule_change log and the class_session.moved / .cancelled / .added audit actions) is journal
 * idx 83, after 0103_earned_tuition_months (#323). 0105 (teacher availability, #103;
 * tests/db/rollback-0105.ts, idx 84) is newer, so ROLLBACK_0104 runs ROLLBACK_0105 first and
 * REAPPLY_0104 (= UP_0104 + REAPPLY_0105) re-applies it last (DOWN_0104 and UP_0104 are 0104's own
 * files only). Every older chain rolls them back first, as `pnpm db:rollback` would (newest
 * first): ROLLBACK_0103 (tests/db/rollback-0103.ts) runs ROLLBACK_0104 first and REAPPLY_0103
 * (= UP_0103 + REAPPLY_0104) re-applies it last, and every older chain goes through them. Its down
 * script drops the table and restores 0099's audit action list verbatim, and refuses while entries
 * of its three actions exist, so CLEAR_0104 removes them first (owner role, inside the test's
 * rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0105, ROLLBACK_0105 } from "./rollback-0105";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0104 = ["class_session.moved", "class_session.cancelled", "class_session.added"] as const;
export const CLEAR_0104 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0104.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0104 = readFileSync(path.join(DIR, "down", "0104_schedule_change.sql"), "utf8");
export const UP_0104 = readFileSync(path.join(DIR, "0104_schedule_change.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0105 (ROLLBACK_0105), then 0104's audit entries cleared, then its down script. */
export const ROLLBACK_0104 = `${ROLLBACK_0105}\n${CLEAR_0104}\n${DOWN_0104}`;
/**
 * Back after ROLLBACK_0104: 0104, then 0105 (the cleared entries and the log rows stay gone; the
 * test's transaction is rolled back).
 */
export const REAPPLY_0104 = `${UP_0104}\n${REAPPLY_0105}`;
