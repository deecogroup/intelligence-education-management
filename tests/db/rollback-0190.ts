/**
 * Rolling back an older migration inside a test: 0190 (a corrected mark counts from the correction, #653) is journal
 * idx 154, after 0188_absence_conversations. 0191 (#514; tests/db/rollback-0191.ts) is newer: ROLLBACK_0190 runs
 * ROLLBACK_0191 first and REAPPLY_0190 re-applies it last. ROLLBACK_0188 (tests/db/rollback-0188.ts) runs ROLLBACK_0190
 * first. Deferred constraint checks run first (in ROLLBACK_0191): the down script alters attendance. Nothing to clear,
 * never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0191, ROLLBACK_0191 } from "./rollback-0191";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0190 = readFileSync(path.join(DIR, "down", "0190_correction_day_counts.sql"), "utf8");
export const UP_0190 = readFileSync(path.join(DIR, "0190_correction_day_counts.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0191 is newer: ROLLBACK_0191 first, then 0190's down script. */
export const ROLLBACK_0190 = `${ROLLBACK_0191}\n${DOWN_0190}`;
/** Back after ROLLBACK_0190: 0190, then 0191. */
export const REAPPLY_0190 = `${UP_0190}\n${REAPPLY_0191}`;
