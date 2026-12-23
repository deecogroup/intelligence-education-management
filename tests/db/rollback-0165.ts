/**
 * Rolling back an older migration inside a test: 0165 (enrolment.status is written by database
 * functions only, #429) is journal idx 131, after 0164_cancel_closure_link (#369). 0166 (class change
 * notices, #399; tests/db/rollback-0166.ts, idx 132) is newer: ROLLBACK_0165 runs ROLLBACK_0166 first
 * and REAPPLY_0165 (= UP_0165 + REAPPLY_0166) re-applies it last, so every older chain does too, newest
 * first: ROLLBACK_0164 (tests/db/rollback-0164.ts) runs ROLLBACK_0165 first and REAPPLY_0164
 * (= UP_0164 + REAPPLY_0165) re-applies it last. Nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0166, ROLLBACK_0166 } from "./rollback-0166";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0165 = readFileSync(path.join(DIR, "down", "0165_enrolment_status_writes.sql"), "utf8");
export const UP_0165 = readFileSync(path.join(DIR, "0165_enrolment_status_writes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0166 is newer: ROLLBACK_0166 first, then 0165's down script. */
export const ROLLBACK_0165 = `${ROLLBACK_0166}\n${DOWN_0165}`;
/** Back after ROLLBACK_0165: 0165, then 0166. */
export const REAPPLY_0165 = `${UP_0165}\n${REAPPLY_0166}`;
