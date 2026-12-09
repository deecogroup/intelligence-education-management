/**
 * Rolling back an older migration inside a test: 0085 (portal attendance and make-up credits,
 * #133) replaces 0054's app_portal_student_sessions (DROP + CREATE: a column added) and 0063's
 * makeup_credit_owner_select, and adds two portal definers and makeup_credit_portal_read. Journal
 * idx 71, after 0084_promotion_price_decisions; 0088 (message log, #131; tests/db/rollback-0088.ts,
 * idx 72) is newer, so ROLLBACK_0085 runs ROLLBACK_0088 first and REAPPLY_0085 (= UP_0085 +
 * UP_0088) re-applies it (0088 touches none of 0085's objects; DOWN_0085 and UP_0085 are 0085's own
 * files only). It is rolled back before 0084, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0084 (tests/db/rollback-0084.ts) runs ROLLBACK_0085 first and REAPPLY_0084 (= UP_0084 +
 * REAPPLY_0085) re-applies it; ROLLBACK_0083 /
 * REAPPLY_0083 and ROLLBACK_0082 / REAPPLY_0082 use those, and so every older chain inherits it. A test that runs an older down
 * script on its own that restores app_portal_student_sessions (0054's down) runs ROLLBACK_0085
 * before it and REAPPLY_0085 after its up. No audit action and no data of its own are involved:
 * nothing to clear for 0085, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0088, UP_0088 } from "./rollback-0088";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0085 = readFileSync(path.join(DIR, "down", "0085_portal_attendance.sql"), "utf8");
export const UP_0085 = readFileSync(path.join(DIR, "0085_portal_attendance.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0088 (ROLLBACK_0088), then 0085's down script (no data to clear). */
export const ROLLBACK_0085 = `${ROLLBACK_0088}\n${DOWN_0085}`;
/** Back after ROLLBACK_0085: 0085, then 0088. */
export const REAPPLY_0085 = `${UP_0085}\n${UP_0088}`;
