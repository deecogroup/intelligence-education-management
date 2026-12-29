/**
 * Rolling back an older migration inside a test: 0178 (custom student fields, #172) is journal idx 142,
 * after 0176_early_renewal_pause_lessons_left. 0177 (#159; tests/db/rollback-0177.ts) is newer (idx 143):
 * ROLLBACK_0178 runs ROLLBACK_0177 first and REAPPLY_0178 re-applies it last; ROLLBACK_0176 (tests/db/rollback-0176.ts) runs ROLLBACK_0178 first and
 * REAPPLY_0176 (= UP_0176 + REAPPLY_0178) re-applies it last. It refuses while custom fields or student_field.*
 * audit entries exist; the seed has none.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0177, ROLLBACK_0177 } from "./rollback-0177";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0178 = readFileSync(path.join(DIR, "down", "0178_student_custom_fields.sql"), "utf8");
export const UP_0178 = readFileSync(path.join(DIR, "0178_student_custom_fields.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0177 is newer: ROLLBACK_0177 first, then 0178's down script. */
export const ROLLBACK_0178 = `${ROLLBACK_0177}\n${DOWN_0178}`;
/** Back after ROLLBACK_0178: 0178, then 0177. */
export const REAPPLY_0178 = `${UP_0178}\n${REAPPLY_0177}`;
