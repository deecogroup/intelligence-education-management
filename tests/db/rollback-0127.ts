/**
 * Rolling back an older migration inside a test: 0127 (staff users follow-ups, #370: the HR /
 * branch-manager exception on user_branch needs a linked teacher profile, an email change ends
 * live reset links as `email_changed`, app_password_reset_check answers 'expired' for every unused
 * ended link, app_staff_message_recipient locks the login's row) is the newest migration (journal
 * idx 99, after 0124_signin_hardening, #361; 0123, 0125 and 0126 are reserved by other open work
 * and chain in between on merge). Every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0124 (tests/db/rollback-0124.ts) runs ROLLBACK_0127 first and
 * REAPPLY_0124 (= UP_0124 + REAPPLY_0127) re-applies it last; older chains reach it through 0124.
 * 0127 adds no audit action, so there is nothing to clear; its down script rewrites links ended
 * as `email_changed` to `replaced` itself.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0127 = readFileSync(path.join(DIR, "down", "0127_staff_users_followups.sql"), "utf8");
export const UP_0127 = readFileSync(path.join(DIR, "0127_staff_users_followups.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0127 is the newest migration: its down script. */
export const ROLLBACK_0127 = DOWN_0127;
/** Back after ROLLBACK_0127 (the test's transaction is rolled back). */
export const REAPPLY_0127 = UP_0127;
