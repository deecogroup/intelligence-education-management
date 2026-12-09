/**
 * Rolling back an older migration inside a test: 0086 (availability, leave requests,
 * substitutions and room bookings, #76) is journal idx 72, after 0085_portal_attendance. 0087
 * (pay and waiting lists, #116; tests/db/rollback-0087.ts, idx 73) is newer, so ROLLBACK_0086 runs
 * ROLLBACK_0087 first and REAPPLY_0086 (= UP_0086 + REAPPLY_0087) re-applies it (0087 touches none
 * of 0086's objects and 0086 none of 0087's; DOWN_0086 and UP_0086 are 0086's own files only). It
 * is rolled back early, as `pnpm db:rollback` would (newest first). ROLLBACK_0085
 * (tests/db/rollback-0085.ts) runs ROLLBACK_0086 first and REAPPLY_0085 re-applies REAPPLY_0086
 * after UP_0085; every older chain (ROLLBACK_0084, ROLLBACK_0083,
 * ROLLBACK_0082, ...) uses those, so it rolls 0086 back first and re-applies it last. 0086 adds no
 * audit action; it redefines 0085's app_portal_student_attendance and app_portal_student_sessions
 * (make-up and trial places) and its down script restores 0085's text verbatim. Its down script refuses while a make-up or trial roster place exists, so
 * those places (and attendance on them) are cleared first (owner role, inside the test's
 * rolled-back transaction). The five new tables are dropped with their rows (seed rows included);
 * REAPPLY_0086 recreates them empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0087, ROLLBACK_0087 } from "./rollback-0087";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0086 = [
  `ALTER TABLE attendance NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE class_enrolment NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM attendance a USING class_enrolment ce WHERE ce.id = a.class_enrolment_id AND ce.tag <> 'regular';`,
  `DELETE FROM class_enrolment WHERE tag <> 'regular';`,
  `ALTER TABLE class_enrolment FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE attendance FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0086 = readFileSync(path.join(DIR, "down", "0086_availability_leave_rooms.sql"), "utf8");
export const UP_0086 = readFileSync(path.join(DIR, "0086_availability_leave_rooms.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0087 (ROLLBACK_0087), then make-up and trial places cleared, then 0086's down script. */
export const ROLLBACK_0086 = `${ROLLBACK_0087}\n${CLEAR_0086}\n${DOWN_0086}`;
/** Back after ROLLBACK_0086: 0086, then 0087. */
export const REAPPLY_0086 = `${UP_0086}\n${REAPPLY_0087}`;
