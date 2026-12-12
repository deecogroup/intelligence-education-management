/**
 * Rolling back an older migration inside a test: 0129 (database rule hardening, #196: the
 * anonymous-actor SELECT policies on teacher, course and tenant_setting with
 * app_setting_portal_readable, and the enrolment_roster_closed constraint trigger) (journal idx
 * 100, after 0125_next_level_proposal, #146; 0126, 0127 and 0128 are reserved by other open work
 * and chain in between on merge). 0130 (staff users follow-ups, #370; tests/db/rollback-0130.ts,
 * idx 101) is newer, so ROLLBACK_0129 runs ROLLBACK_0130 first and REAPPLY_0129 (= UP_0129 +
 * REAPPLY_0130) re-applies it last. Every older chain rolls 0129 back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0125 (tests/db/rollback-0125.ts) runs ROLLBACK_0129 first and
 * REAPPLY_0125 (= UP_0125 + REAPPLY_0129) re-applies it last, and every older chain goes through
 * them. 0132 (make-up scheduling, #126, idx 102) is reached only through 0130 (ROLLBACK_0130
 * runs ROLLBACK_0132 first), and 0133 (schedule change messages, #139, idx 103) only through 0132. 0129 adds no audit action and stores no data: nothing to clear.
 *
 * Locks (#417): DOWN_0129 and UP_0129 drop and create a trigger and policies, so every chain through
 * 0129 (everything from 0125 down) holds ACCESS EXCLUSIVE locks on enrolment, tenant_setting, course
 * and teacher until its owner-role transaction ends. Files run one at a time (vitest.db.config.ts,
 * fileParallelism false); inside a file, do not query those tables from another connection while a
 * chain's transaction is open, or the test waits for itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0130, ROLLBACK_0130 } from "./rollback-0130";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0129 = readFileSync(path.join(DIR, "down", "0129_db_rule_hardening.sql"), "utf8");
export const UP_0129 = readFileSync(path.join(DIR, "0129_db_rule_hardening.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0130 (ROLLBACK_0130), then 0129's down script (nothing to clear). */
export const ROLLBACK_0129 = `${ROLLBACK_0130}\n${DOWN_0129}`;
/** Back after ROLLBACK_0129: 0129, then 0130 (the test's transaction is rolled back). */
export const REAPPLY_0129 = `${UP_0129}\n${REAPPLY_0130}`;
