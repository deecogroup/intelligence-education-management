/**
 * Rolling back a migration older than 0063 inside a test: 0063 (make-up credits, renewals,
 * assessments, inbound messages, #115) references absence_report, follow_up_task, enrolment,
 * class_session, guardian and other older objects, so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Its down script refuses while rows of its six tables
 * exist, so they are cleared first with the renewal tasks that name them (owner role, inside the
 * test's rolled-back transaction). A test that re-applies an older migration re-applies UP_0063
 * last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0063 = [
  `ALTER TABLE follow_up_task NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE follow_up_task DISABLE TRIGGER follow_up_task_guard;`,
  `DELETE FROM follow_up_task WHERE kind = 'renewal';`,
  `ALTER TABLE follow_up_task ENABLE TRIGGER follow_up_task_guard;`,
  `ALTER TABLE follow_up_task FORCE ROW LEVEL SECURITY;`,
  ...["inbound_message", "absence_conversation", "assessment", "makeup_credit", "renewal", "renewal_rule"].flatMap((t) => [
    `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY;`,
    `DELETE FROM ${t};`,
    `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;`,
  ]),
].join("\n");
export const DOWN_0063 = readFileSync(path.join(DIR, "down", "0063_student_care_renewals.sql"), "utf8");
export const UP_0063 = readFileSync(path.join(DIR, "0063_student_care_renewals.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Rows cleared, then 0063 rolled back. */
export const ROLLBACK_0063 = `${CLEAR_0063}\n${DOWN_0063}`;
