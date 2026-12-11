/**
 * Rolling back an older migration inside a test: 0125 (next-level proposal, #146:
 * class.preceding_class_id with class_preceding_guard, the renewal due reason next_level,
 * app_renewal_open_next_level and the class.next_level_confirmed audit action) is the newest
 * migration but one (journal idx 99, after 0124_signin_hardening, #361): 0129 (#196,
 * tests/db/rollback-0129.ts, idx 100) is newer, so ROLLBACK_0125 runs ROLLBACK_0129 first and
 * REAPPLY_0125 (= UP_0125 + REAPPLY_0129) re-applies it last. Every older chain rolls 0125 back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0124 (tests/db/rollback-0124.ts)
 * runs ROLLBACK_0125 first and REAPPLY_0124 (= UP_0124 + REAPPLY_0125) re-applies it last, and every
 * older chain goes through them, so 0125 is reached only through 0124. Its down script refuses while
 * class.next_level_confirmed entries or renewals with due reason next_level exist, so CLEAR_0125
 * removes them first, with those renewals' follow-up tasks (owner role, inside the test's
 * rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0129, ROLLBACK_0129 } from "./rollback-0129";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0125 = ["class.next_level_confirmed"] as const;
export const CLEAR_0125 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE renewal NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE follow_up_task NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0125.map((a) => `'${a}'`).join(", ")});`,
  `DELETE FROM follow_up_task WHERE renewal_id IN (SELECT id FROM renewal WHERE due_reason = 'next_level');`,
  `DELETE FROM renewal WHERE due_reason = 'next_level';`,
  `ALTER TABLE follow_up_task FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE renewal FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0125 = readFileSync(path.join(DIR, "down", "0125_next_level_proposal.sql"), "utf8");
export const UP_0125 = readFileSync(path.join(DIR, "0125_next_level_proposal.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0129 (ROLLBACK_0129), then 0125's audit entries and next_level renewals cleared, then its down script. */
export const ROLLBACK_0125 = `${ROLLBACK_0129}\n${CLEAR_0125}\n${DOWN_0125}`;
/** Back after ROLLBACK_0125: 0125, then 0129 (the cleared entries and renewals stay gone; the test's transaction is rolled back). */
export const REAPPLY_0125 = `${UP_0125}\n${REAPPLY_0129}`;
