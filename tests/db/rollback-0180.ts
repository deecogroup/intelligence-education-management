/**
 * Rolling back an older migration inside a test: 0180 (last lesson day, renewal end after pauses, #653) is
 * journal idx 145, after 0179_merge_keeps_custom_field_values. 0182 (#162; tests/db/rollback-0182.ts) is newer:
 * ROLLBACK_0180 runs ROLLBACK_0182 first and REAPPLY_0180 re-applies it last; ROLLBACK_0179
 * (tests/db/rollback-0179.ts) runs ROLLBACK_0180 first and REAPPLY_0179 re-applies it last. Nothing to clear:
 * functions only, never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0182, ROLLBACK_0182 } from "./rollback-0182";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0180 = readFileSync(path.join(DIR, "down", "0180_last_lesson_day_renewal_end.sql"), "utf8");
export const UP_0180 = readFileSync(path.join(DIR, "0180_last_lesson_day_renewal_end.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0182 is newer: ROLLBACK_0182 first, then 0180's down script. */
export const ROLLBACK_0180 = `${ROLLBACK_0182}\n${DOWN_0180}`;
/** Back after ROLLBACK_0180: 0180, then 0182. */
export const REAPPLY_0180 = `${UP_0180}\n${REAPPLY_0182}`;
