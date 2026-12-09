/**
 * Rolling back an older migration inside a test: 0085 (portal attendance and make-up credits,
 * #133) replaces 0054's app_portal_student_sessions (DROP + CREATE: a column added) and 0063's
 * makeup_credit_owner_select, and adds two portal definers and makeup_credit_portal_read. It is the
 * newest migration (journal idx 71, after 0084_promotion_price_decisions), so it is rolled back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0084 (tests/db/rollback-0084.ts)
 * runs ROLLBACK_0085 first and REAPPLY_0084 (= UP_0084 + UP_0085) re-applies it; ROLLBACK_0083 /
 * REAPPLY_0083 and ROLLBACK_0082 / REAPPLY_0082 use those, and so every older chain inherits it. A test that runs an older down
 * script on its own that restores app_portal_student_sessions (0054's down) runs ROLLBACK_0085
 * before it and UP_0085 after its up. No audit action and no data are involved: nothing to clear, and its down script
 * never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0085 = readFileSync(path.join(DIR, "down", "0085_portal_attendance.sql"), "utf8");
export const UP_0085 = readFileSync(path.join(DIR, "0085_portal_attendance.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0085 is the newest migration (no data to clear: its down script). */
export const ROLLBACK_0085 = DOWN_0085;
