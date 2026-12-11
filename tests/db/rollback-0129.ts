/**
 * Rolling back an older migration inside a test: 0129 (database rule hardening, #196: the
 * anonymous-actor SELECT policies on teacher, course and tenant_setting with
 * app_setting_portal_readable, and the enrolment_roster_closed constraint trigger) is the newest
 * migration (journal idx 100, after 0125_next_level_proposal, #146; 0126, 0127 and 0128 are
 * reserved by other open work and chain in between on merge), so every older chain rolls it back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0125 (tests/db/rollback-0125.ts) runs
 * ROLLBACK_0129 first and REAPPLY_0125 (= UP_0125 + REAPPLY_0129) re-applies it last, and every
 * older chain goes through them. 0129 adds no audit action and stores no data: nothing to clear.
 *
 * Locks (#417): DOWN_0129 and UP_0129 drop and create a trigger and policies, so every chain through
 * 0129 (everything from 0125 down) holds ACCESS EXCLUSIVE locks on enrolment, tenant_setting, course
 * and teacher until its owner-role transaction ends. Files run one at a time (vitest.db.config.ts,
 * fileParallelism false); inside a file, do not query those tables from another connection while a
 * chain's transaction is open, or the test waits for itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0129 = readFileSync(path.join(DIR, "down", "0129_db_rule_hardening.sql"), "utf8");
export const UP_0129 = readFileSync(path.join(DIR, "0129_db_rule_hardening.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0129 is the newest migration: its down script (nothing to clear). */
export const ROLLBACK_0129 = DOWN_0129;
/** Back after ROLLBACK_0129. */
export const REAPPLY_0129 = UP_0129;
