/**
 * Rolling back an older migration inside a test: 0124 (sign-in hardening, #361: the platform
 * table signed_out_ip_hit with app_signed_out_ip_hit / app_signed_out_ip_cleanup, the redeem that
 * cancels queued reset emails, the recipient rule and two staff_message policies; journal idx 98,
 * after 0122_waiting_list_opening, #145). 0126 (schedule change messages, #139;
 * tests/db/rollback-0126.ts, idx 99) is newer, so ROLLBACK_0124 runs ROLLBACK_0126 first and
 * REAPPLY_0124 (= UP_0124 + REAPPLY_0126) re-applies it last. Every older chain rolls 0124 back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0122 (tests/db/rollback-0122.ts)
 * runs ROLLBACK_0124 first and REAPPLY_0122 (= UP_0122 + REAPPLY_0124) re-applies it last; older
 * chains reach it through 0122. 0124 adds no audit action, so there is nothing to clear; the
 * counters go with the table and re-applying leaves it empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0126, ROLLBACK_0126 } from "./rollback-0126";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0124 = readFileSync(path.join(DIR, "down", "0124_signin_hardening.sql"), "utf8");
export const UP_0124 = readFileSync(path.join(DIR, "0124_signin_hardening.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0126 (ROLLBACK_0126), then 0124's down script. */
export const ROLLBACK_0124 = `${ROLLBACK_0126}\n${DOWN_0124}`;
/** Back after ROLLBACK_0124: 0124, then 0126 (the test's transaction is rolled back). */
export const REAPPLY_0124 = `${UP_0124}\n${REAPPLY_0126}`;
