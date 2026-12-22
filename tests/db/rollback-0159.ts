/**
 * Rolling back an older migration inside a test: 0159 (merged records as targets, #493:
 * app_refuse_merged_record() with its lock, as SECURITY DEFINER, and the refusal on every table that
 * names a student or a parent) is the newest migration (journal idx 125, after
 * 0158_discount_request_followups, #487-#489), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0158 (tests/db/rollback-0158.ts) runs ROLLBACK_0159
 * first and REAPPLY_0158 (= UP_0158 + REAPPLY_0159) re-applies it last, so 0159 is reached only through
 * 0158 (and every older chain only through 0158's). Function and triggers only: nothing to clear, and
 * its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0159 = readFileSync(path.join(DIR, "down", "0159_merged_record_targets.sql"), "utf8");
export const UP_0159 = readFileSync(path.join(DIR, "0159_merged_record_targets.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0159 is the newest migration: its down script (no rows to clear). */
export const ROLLBACK_0159 = DOWN_0159;
/** Back after ROLLBACK_0159. */
export const REAPPLY_0159 = UP_0159;
