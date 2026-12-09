/**
 * Rolling back an older migration inside a test: 0085 (portal attendance and make-up credits,
 * #133) replaces 0054's app_portal_student_sessions (DROP + CREATE: a column added) and 0063's
 * makeup_credit_owner_select, and adds two portal definers and makeup_credit_portal_read. Journal
 * idx 71, after 0084_promotion_price_decisions; 0087 (pay and waiting lists, #116;
 * tests/db/rollback-0087.ts, idx 72) is newer, so ROLLBACK_0085 runs ROLLBACK_0087 first and
 * REAPPLY_0085 (= UP_0085 + REAPPLY_0087) re-applies it (0087 touches none of 0085's objects and
 * 0085 none of 0087's; DOWN_0085 and UP_0085 are 0085's own files only). It is rolled back early,
 * as `pnpm db:rollback` would (newest first): ROLLBACK_0084 (tests/db/rollback-0084.ts) runs
 * ROLLBACK_0085 first and REAPPLY_0084 (= UP_0084 + REAPPLY_0085) re-applies it; ROLLBACK_0083 /
 * REAPPLY_0083 and ROLLBACK_0082 / REAPPLY_0082 use those, and so every older chain inherits it. A test that runs an older down
 * script on its own that restores app_portal_student_sessions (0054's down) runs ROLLBACK_0085
 * before it and REAPPLY_0085 after its up. No audit action and no data of 0085 are involved: nothing
 * of its own to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0087, ROLLBACK_0087 } from "./rollback-0087";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0085 = readFileSync(path.join(DIR, "down", "0085_portal_attendance.sql"), "utf8");
export const UP_0085 = readFileSync(path.join(DIR, "0085_portal_attendance.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0087 (ROLLBACK_0087), then 0085's down script (no data of its own to clear). */
export const ROLLBACK_0085 = `${ROLLBACK_0087}\n${DOWN_0085}`;
/** Back after ROLLBACK_0085: 0085, then 0087. */
export const REAPPLY_0085 = `${UP_0085}\n${REAPPLY_0087}`;
