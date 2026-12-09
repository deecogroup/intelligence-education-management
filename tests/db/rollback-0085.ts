/**
 * Rolling back an older migration inside a test: 0085 (portal attendance and make-up credits,
 * #133) replaces 0054's app_portal_student_sessions (DROP + CREATE: a column added) and 0063's
 * makeup_credit_owner_select, and adds two portal definers and makeup_credit_portal_read. Journal
 * idx 71, after 0084_promotion_price_decisions. 0086 (availability, leave and room bookings, #76;
 * tests/db/rollback-0086.ts, idx 72) is newer and redefines 0085's app_portal_student_attendance
 * and app_portal_student_sessions (make-up and trial places), so ROLLBACK_0085 runs ROLLBACK_0086
 * first (its down script restores 0085's text verbatim; ROLLBACK_0086 itself rolls 0087, #116,
 * idx 73, back first) and REAPPLY_0085 re-applies REAPPLY_0086 (0086, then 0087)
 * after UP_0085. ROLLBACK_0084 (tests/db/rollback-0084.ts) runs ROLLBACK_0085 first and
 * REAPPLY_0084 (= UP_0084 + REAPPLY_0085) re-applies it; ROLLBACK_0083 / REAPPLY_0083 and
 * ROLLBACK_0082 / REAPPLY_0082 use those, and so every older chain inherits it. A test that runs
 * an older down script on its own that restores app_portal_student_sessions (0054's down) runs
 * ROLLBACK_0085 before it and REAPPLY_0085 after its up. No audit action and no data are involved
 * in 0085: nothing to clear for it, and its down script never refuses (0086's clearing is part of
 * ROLLBACK_0086).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0086, ROLLBACK_0086 } from "./rollback-0086";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0085 = readFileSync(path.join(DIR, "down", "0085_portal_attendance.sql"), "utf8");
export const UP_0085 = readFileSync(path.join(DIR, "0085_portal_attendance.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0086 (ROLLBACK_0086), then 0085's down script (no data to clear). */
export const ROLLBACK_0085 = `${ROLLBACK_0086}\n${DOWN_0085}`;
/** Back after ROLLBACK_0085: 0085, then 0086. */
export const REAPPLY_0085 = `${UP_0085}\n${REAPPLY_0086}`;
