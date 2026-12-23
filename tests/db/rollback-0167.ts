/**
 * Rolling back an older migration inside a test: 0167 (enrolment.end_date is written by database
 * functions only, #570) comes after 0165_enrolment_status_writes (#429). 0169 (pay statement line
 * version, #317; tests/db/rollback-0169.ts) is newer: ROLLBACK_0167 runs ROLLBACK_0169 first and
 * REAPPLY_0167 (= UP_0167 + REAPPLY_0169) re-applies it last, so every older chain does too, newest
 * first: ROLLBACK_0165 (tests/db/rollback-0165.ts) runs ROLLBACK_0167 first and REAPPLY_0165
 * (= UP_0165 + REAPPLY_0167) re-applies it last. Nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0169, ROLLBACK_0169 } from "./rollback-0169";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0167 = readFileSync(path.join(DIR, "down", "0167_enrolment_end_date_writes.sql"), "utf8");
export const UP_0167 = readFileSync(path.join(DIR, "0167_enrolment_end_date_writes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0169 is newer: ROLLBACK_0169 first, then 0167's down script. */
export const ROLLBACK_0167 = `${ROLLBACK_0169}\n${DOWN_0167}`;
/** Back after ROLLBACK_0167: 0167, then 0169. */
export const REAPPLY_0167 = `${UP_0167}\n${REAPPLY_0169}`;
