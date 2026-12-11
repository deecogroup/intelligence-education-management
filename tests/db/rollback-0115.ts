/**
 * Rolling back an older migration inside a test: 0115 (substitutes, #106: the substitute.assigned /
 * substitute.removed audit actions, the schedule_change kind `substitute` with its guard branch, and
 * the definer app_substitute_availability; journal idx 90, after 0114_password_reset, #179). 0116
 * (class test sheets, #173; tests/db/rollback-0116.ts) is newer, so ROLLBACK_0115 runs
 * ROLLBACK_0116 first and REAPPLY_0115 (= UP_0115 + REAPPLY_0116) re-applies it last, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0114 (tests/db/rollback-0114.ts) runs
 * ROLLBACK_0115 first and REAPPLY_0114 (= UP_0114 + REAPPLY_0115) re-applies it last, and every
 * older chain (ROLLBACK_0113, ROLLBACK_0112, ROLLBACK_0110, ...) goes through them. Its down script
 * refuses while substitute.* audit entries or `substitute` schedule changes exist, so CLEAR_0115
 * removes them first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0116, ROLLBACK_0116 } from "./rollback-0116";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0115 = ["substitute.assigned", "substitute.removed"] as const;
export const CLEAR_0115 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0115.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE schedule_change NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM schedule_change WHERE kind = 'substitute';`,
  `ALTER TABLE schedule_change FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0115 = readFileSync(path.join(DIR, "down", "0115_substitutes.sql"), "utf8");
export const UP_0115 = readFileSync(path.join(DIR, "0115_substitutes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0116 (ROLLBACK_0116), then 0115's audit entries and log rows cleared, then its down script. */
export const ROLLBACK_0115 = `${ROLLBACK_0116}\n${CLEAR_0115}\n${DOWN_0115}`;
/**
 * Back after ROLLBACK_0115: 0115, then 0116 (the cleared entries, rows and sheets stay gone; the
 * test's transaction is rolled back).
 */
export const REAPPLY_0115 = `${UP_0115}\n${REAPPLY_0116}`;
