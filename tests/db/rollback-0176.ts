/**
 * Rolling back an older migration inside a test: 0176 (early renewal by the real end of a course, #638) is
 * journal idx 141, after 0175_import_teachers_rooms_classes. 0178 (#172; tests/db/rollback-0178.ts) is newer:
 * ROLLBACK_0176 runs ROLLBACK_0178 first and REAPPLY_0176 re-applies it last; ROLLBACK_0175
 * (tests/db/rollback-0175.ts) runs ROLLBACK_0176 first and REAPPLY_0175 (= UP_0175 + REAPPLY_0176) re-applies
 * it last. Nothing to clear: it replaces four functions, adds two and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0178, ROLLBACK_0178 } from "./rollback-0178";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0176 = readFileSync(path.join(DIR, "down", "0176_early_renewal_pause_lessons_left.sql"), "utf8");
export const UP_0176 = readFileSync(path.join(DIR, "0176_early_renewal_pause_lessons_left.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0178 is newer: ROLLBACK_0178 first, then 0176's down script. */
export const ROLLBACK_0176 = `${ROLLBACK_0178}\n${DOWN_0176}`;
/** Back after ROLLBACK_0176: 0176, then 0178. */
export const REAPPLY_0176 = `${UP_0176}\n${REAPPLY_0178}`;
