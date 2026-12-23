/**
 * Rolling back an older migration inside a test: 0166 (class change notices and the release of trial
 * places, #399) is the newest migration (journal idx 132, after 0165_enrolment_status_writes, #429), so
 * every older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0165
 * (tests/db/rollback-0165.ts) runs ROLLBACK_0166 first and REAPPLY_0165 (= UP_0165 + REAPPLY_0166)
 * re-applies it last. Its down script refuses while a `class_update` row exists, so CLEAR_0166
 * removes them first, with their notices and messages (owner role, inside the test's rolled-back
 * transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");
const TABLES = ["message", "schedule_notice", "schedule_change"];

export const CLEAR_0166 = [
  ...TABLES.map((t) => `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY;`),
  `DELETE FROM message WHERE related_type = 'schedule_notice' AND related_id IN (SELECT id FROM schedule_notice WHERE class_id IS NOT NULL);`,
  `DELETE FROM schedule_notice WHERE class_id IS NOT NULL;`,
  `DELETE FROM schedule_change WHERE kind = 'class_update';`,
  ...TABLES.map((t) => `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;`),
].join("\n");
export const DOWN_0166 = readFileSync(path.join(DIR, "down", "0166_class_notice_and_trial_release.sql"), "utf8");
export const UP_0166 = readFileSync(path.join(DIR, "0166_class_notice_and_trial_release.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0166 is the newest migration: its rows cleared, then its down script. */
export const ROLLBACK_0166 = `${CLEAR_0166}\n${DOWN_0166}`;
/** Back after ROLLBACK_0166. */
export const REAPPLY_0166 = UP_0166;
