/**
 * Rolling back an older migration inside a test: 0169 (pay statement lines raise the statement's
 * version, #317) is journal idx 134, after 0168_class_notice_and_trial_release (#399). 0170 (limits on
 * heavy requests per user, #575; tests/db/rollback-0170.ts) is newer: ROLLBACK_0169 runs ROLLBACK_0170
 * first and REAPPLY_0169 (= UP_0169 + REAPPLY_0170) re-applies it last, so every older chain does too:
 * ROLLBACK_0168 (tests/db/rollback-0168.ts) runs ROLLBACK_0169 first and REAPPLY_0168 (= UP_0168 + REAPPLY_0169)
 * re-applies it last. Nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0170, ROLLBACK_0170 } from "./rollback-0170";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0169 = readFileSync(path.join(DIR, "down", "0169_pay_statement_line_version.sql"), "utf8");
export const UP_0169 = readFileSync(path.join(DIR, "0169_pay_statement_line_version.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0170 is newer: ROLLBACK_0170 first, then 0169's down script. */
export const ROLLBACK_0169 = `${ROLLBACK_0170}\n${DOWN_0169}`;
/** Back after ROLLBACK_0169: 0169, then 0170. */
export const REAPPLY_0169 = `${UP_0169}\n${REAPPLY_0170}`;
