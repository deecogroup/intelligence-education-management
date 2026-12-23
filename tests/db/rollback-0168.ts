/**
 * Rolling back an older migration inside a test: 0168 (class change notices and the release of trial
 * places, #399) is journal idx 133, after 0167_enrolment_end_date_writes (#570). 0169 (pay statement
 * line version, #317; tests/db/rollback-0169.ts) is newer: ROLLBACK_0168 runs ROLLBACK_0169 first and
 * REAPPLY_0168 (= UP_0168 + REAPPLY_0169) re-applies it last, so every older chain does too, newest
 * first: ROLLBACK_0167 (tests/db/rollback-0167.ts) runs ROLLBACK_0168 first and REAPPLY_0167
 * (= UP_0167 + REAPPLY_0168) re-applies it last. Its down script refuses while a `class_update` row exists, so CLEAR_0168
 * removes them first, with their notices and messages (owner role, inside the test's rolled-back
 * transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0169, ROLLBACK_0169 } from "./rollback-0169";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");
const TABLES = ["message", "schedule_notice", "schedule_change"];

export const CLEAR_0168 = [
  ...TABLES.map((t) => `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY;`),
  `DELETE FROM message WHERE related_type = 'schedule_notice' AND related_id IN (SELECT id FROM schedule_notice WHERE class_id IS NOT NULL);`,
  `DELETE FROM schedule_notice WHERE class_id IS NOT NULL;`,
  `DELETE FROM schedule_change WHERE kind = 'class_update';`,
  ...TABLES.map((t) => `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;`),
].join("\n");
export const DOWN_0168 = readFileSync(path.join(DIR, "down", "0168_class_notice_and_trial_release.sql"), "utf8");
export const UP_0168 = readFileSync(path.join(DIR, "0168_class_notice_and_trial_release.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0169 is newer: ROLLBACK_0169 first, then 0168's rows cleared and its down script. */
export const ROLLBACK_0168 = `${ROLLBACK_0169}\n${CLEAR_0168}\n${DOWN_0168}`;
/** Back after ROLLBACK_0168: 0168, then 0169. */
export const REAPPLY_0168 = `${UP_0168}\n${REAPPLY_0169}`;
