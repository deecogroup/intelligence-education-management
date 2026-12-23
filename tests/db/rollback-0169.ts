/**
 * Rolling back an older migration inside a test: 0169 (pay statement lines raise the statement's
 * version, #317) is the newest migration (journal idx 134, after 0168_class_notice_and_trial_release,
 * #399), so every older chain rolls it back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0168 (tests/db/rollback-0168.ts) runs ROLLBACK_0169 first and REAPPLY_0168 (= UP_0168 + REAPPLY_0169)
 * re-applies it last. Nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0169 = readFileSync(path.join(DIR, "down", "0169_pay_statement_line_version.sql"), "utf8");
export const UP_0169 = readFileSync(path.join(DIR, "0169_pay_statement_line_version.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0169 is the newest migration: its down script. */
export const ROLLBACK_0169 = DOWN_0169;
/** Back after ROLLBACK_0169. */
export const REAPPLY_0169 = UP_0169;
