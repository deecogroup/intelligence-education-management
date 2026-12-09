/**
 * Rolling back an older migration inside a test: 0086 (availability, leave requests,
 * substitutions and room bookings, #76) is the newest migration (journal idx 72, after
 * 0085_portal_attendance), so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). ROLLBACK_0085 (tests/db/rollback-0085.ts) runs ROLLBACK_0086 first and REAPPLY_0085
 * re-applies REAPPLY_0086 after UP_0085; every older chain (ROLLBACK_0084, ROLLBACK_0083,
 * ROLLBACK_0082, ...) uses those, so it rolls 0086 back first and re-applies it last. 0086 adds no
 * audit action; it redefines 0085's app_portal_student_attendance and app_portal_student_sessions
 * (make-up and trial places) and its down script restores 0085's text verbatim. Its down script refuses while a make-up or trial roster place exists, so
 * those places (and attendance on them) are cleared first (owner role, inside the test's
 * rolled-back transaction). The five new tables are dropped with their rows (seed rows included);
 * REAPPLY_0086 recreates them empty.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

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
/** 0086 is the newest migration: make-up and trial places cleared, then its down script. */
export const ROLLBACK_0086 = `${CLEAR_0086}\n${DOWN_0086}`;
/** Back after ROLLBACK_0086. */
export const REAPPLY_0086 = UP_0086;
