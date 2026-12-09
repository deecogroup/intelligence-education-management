/**
 * Rolling back an older migration inside a test: 0086 (availability, leave requests,
 * substitutions and room bookings, #76) is the newest migration (journal idx 71, after
 * 0084_promotion_price_decisions), so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). ROLLBACK_0084 (tests/db/rollback-0084.ts) runs ROLLBACK_0086 first and REAPPLY_0084
 * re-applies UP_0086 after UP_0084; every older chain (ROLLBACK_0083, ROLLBACK_0082, ...) uses
 * those, so it rolls 0086 back first and re-applies it last. 0086 adds no audit action and touches
 * none of 0084's objects. Its down script refuses while a make-up or trial roster place exists, so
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
