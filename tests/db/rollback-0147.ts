/**
 * Rolling back an older migration inside a test: 0147 (placement tests, #165: the table
 * placement_test, assessment.placement_test_id, the assigned teacher on the assessment policies,
 * app_teacher_placement_writer, app_teacher_placement_tests, the consistency triggers and the
 * placement_test.* audit actions) is journal idx 114, after 0146_portal_homework_due (#377; 0145
 * is reserved by another thread). 0148 (data export, #181; tests/db/rollback-0148.ts, idx 115) is
 * newer, so ROLLBACK_0147 runs ROLLBACK_0148 first (which fires pending deferred checks first) and
 * REAPPLY_0147 (= UP_0147 + REAPPLY_0148) re-applies it last. Every older chain rolls 0147 back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0146
 * (tests/db/rollback-0146.ts) runs ROLLBACK_0147 first and REAPPLY_0146 (= UP_0146 + REAPPLY_0147)
 * re-applies it last, so 0147 is reached only through 0146 (and every older chain only through
 * 0146's). Its down script refuses while a placement test or a placement_test.* audit entry exists,
 * so CLEAR_0147 removes them, and the results that name a test (owner role, FORCE RLS lifted inside
 * the test's rolled-back transaction). Pending deferred trigger events (an enrolment inserted
 * earlier in the test: enrolment_renewal_match) are fired first by ROLLBACK_0148 (SET CONSTRAINTS
 * ALL IMMEDIATE, moved there from here); `pnpm db:rollback` runs the down script in a fresh
 * transaction with nothing pending. It restores 0143's audit action list (0144 and 0146 add no action).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0148, ROLLBACK_0148 } from "./rollback-0148";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0147 = [
  "placement_test.booked",
  "placement_test.cancelled",
  "placement_test.result_saved",
  "placement_test.result_removed",
] as const;
export const CLEAR_0147 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0147.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE assessment NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM assessment WHERE placement_test_id IS NOT NULL;`,
  `ALTER TABLE assessment FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE placement_test NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM placement_test;`,
  `ALTER TABLE placement_test FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0147 = readFileSync(path.join(DIR, "down", "0147_placement_tests.sql"), "utf8");
export const UP_0147 = readFileSync(path.join(DIR, "0147_placement_tests.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0148 (ROLLBACK_0148, which fires pending deferred checks first), then 0147's rows cleared and its down script. */
export const ROLLBACK_0147 = `${ROLLBACK_0148}\n${CLEAR_0147}\n${DOWN_0147}`;
/** Back after ROLLBACK_0147: 0147, then 0148 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0147 = `${UP_0147}\n${REAPPLY_0148}`;
