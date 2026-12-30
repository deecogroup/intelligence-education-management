/**
 * Rolling back an older migration inside a test: 0190 (a corrected mark counts from the correction, #653) is
 * journal idx 154, after 0188_absence_conversations. 0192 (tests/db/rollback-0192.ts) is newer: ROLLBACK_0190 runs
 * ROLLBACK_0192 first and REAPPLY_0190 re-applies it last. ROLLBACK_0188 (tests/db/rollback-0188.ts) runs
 * ROLLBACK_0190 first and REAPPLY_0188 re-applies it last.
 * Deferred constraint checks run first (in ROLLBACK_0192): the down script alters attendance. Nothing to clear;
 * 0190 itself never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0192, ROLLBACK_0192 } from "./rollback-0192";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0190 = readFileSync(path.join(DIR, "down", "0190_correction_day_counts.sql"), "utf8");
export const UP_0190 = readFileSync(path.join(DIR, "0190_correction_day_counts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0192 is newer: ROLLBACK_0192 first, then 0190's down script. */
export const ROLLBACK_0190 = `${ROLLBACK_0192}\n${DOWN_0190}`;
/** Back after ROLLBACK_0190: 0190, then 0192. */
export const REAPPLY_0190 = `${UP_0190}\n${REAPPLY_0192}`;
