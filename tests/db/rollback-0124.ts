/**
 * Rolling back an older migration inside a test: 0124 (sign-in hardening, #361: the platform
 * table signed_out_ip_hit with app_signed_out_ip_hit / app_signed_out_ip_cleanup, the redeem that
 * cancels queued reset emails, the recipient rule and two staff_message policies) is the newest
 * but one (journal idx 98, after 0122_waiting_list_opening, #145; 0123 is reserved by other open
 * work and chains in between on merge; 0127 staff users follow-ups, #370, idx 99 is newer:
 * ROLLBACK_0124 runs ROLLBACK_0127 first and REAPPLY_0124 re-applies it last). Every older chain
 * rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0122 (tests/db/rollback-0122.ts) runs ROLLBACK_0124 first and
 * REAPPLY_0122 (= UP_0122 + REAPPLY_0124) re-applies it last; older chains reach it through 0122. 0124 adds no audit action, so there
 * is nothing to clear; the counters go with the table and re-applying leaves it empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0127, ROLLBACK_0127 } from "./rollback-0127";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0124 = readFileSync(path.join(DIR, "down", "0124_signin_hardening.sql"), "utf8");
export const UP_0124 = readFileSync(path.join(DIR, "0124_signin_hardening.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0127 (ROLLBACK_0127), then 0124's down script. */
export const ROLLBACK_0124 = `${ROLLBACK_0127}\n${DOWN_0124}`;
/** Back after ROLLBACK_0124 (the test's transaction is rolled back): 0124, then 0127. */
export const REAPPLY_0124 = `${UP_0124}\n${REAPPLY_0127}`;
