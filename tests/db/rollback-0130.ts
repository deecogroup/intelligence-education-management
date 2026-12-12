/**
 * Rolling back an older migration inside a test: 0130 (staff users follow-ups, #370: the HR /
 * branch-manager exception on user_branch needs a linked teacher profile, an email change ends
 * live reset links as `email_changed`, app_password_reset_check answers 'expired' for every unused
 * ended link, app_staff_message_recipient locks the login's row) is the newest migration (journal
 * idx 101, after 0129_db_rule_hardening, #196; 0123, 0126, 0127 and 0128 are reserved by other open
 * work and chain in between on merge). 0132 (make-up scheduling, #126; tests/db/rollback-0132.ts,
 * idx 102) is newer, so ROLLBACK_0130 runs ROLLBACK_0132 first and REAPPLY_0130 (= UP_0130 +
 * REAPPLY_0132) re-applies it last. Every older chain rolls 0130 back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0129 (tests/db/rollback-0129.ts) runs ROLLBACK_0130 first and
 * REAPPLY_0129 (= UP_0129 + REAPPLY_0130) re-applies it last; older chains reach it through 0129
 * (ROLLBACK_0125 runs ROLLBACK_0129 first), so 0132 is reached only through 0130 (and 0133, idx 103,
 * only through 0132: ROLLBACK_0132 runs ROLLBACK_0133 first). 0130 adds no audit
 * action, so there is nothing to clear; its down script rewrites links ended as `email_changed` to
 * `replaced` itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0132, ROLLBACK_0132 } from "./rollback-0132";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0130 = readFileSync(path.join(DIR, "down", "0130_staff_users_followups.sql"), "utf8");
export const UP_0130 = readFileSync(path.join(DIR, "0130_staff_users_followups.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0132 (ROLLBACK_0132), then 0130's down script (nothing to clear). */
export const ROLLBACK_0130 = `${ROLLBACK_0132}\n${DOWN_0130}`;
/** Back after ROLLBACK_0130: 0130, then 0132 (the test's transaction is rolled back). */
export const REAPPLY_0130 = `${UP_0130}\n${REAPPLY_0132}`;
