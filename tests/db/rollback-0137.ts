/**
 * Rolling back an older migration inside a test: 0137 (slice C review follow-ups, #450: make-ups
 * released when an enrolment ends, renewal sessions left by 0132's rule, the make-up reminder
 * shifted with a same-day move, the substitute kept to the owner and branch managers, and the
 * leave preview limited to the caller's branches) is the newest migration (journal idx 105, after
 * 0135_class_change_message, #378), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0135 (tests/db/rollback-0135.ts) runs
 * ROLLBACK_0137 first and REAPPLY_0135 (= UP_0135 + REAPPLY_0137) re-applies it last, and every
 * older chain goes through them. Its down script refuses nothing (no table, column, CHECK, policy
 * or audit action), so there is no CLEAR step. No audit actions.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0137 = readFileSync(path.join(DIR, "down", "0137_slice_c_review_fixes.sql"), "utf8");
export const UP_0137 = readFileSync(path.join(DIR, "0137_slice_c_review_fixes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0137 is the newest migration: its down script. */
export const ROLLBACK_0137 = DOWN_0137;
/** Back after ROLLBACK_0137. */
export const REAPPLY_0137 = UP_0137;
