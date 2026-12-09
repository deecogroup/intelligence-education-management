/**
 * Rolling back a migration older than 0063 inside a test: 0063 (make-up credits, renewals,
 * assessments, inbound messages, #115) references absence_report, follow_up_task, enrolment,
 * class_session, guardian and other older objects, so it is rolled back first, as
 * `pnpm db:rollback` would (newest first). Its down script refuses while rows of its six tables
 * exist, so they are cleared first with the renewal tasks that name them (owner role, inside the
 * test's rolled-back transaction). 0064 (commission reversal fix, #264; tests/db/rollback-0064.ts),
 * 0067 (a student changes branch only by a transfer, #273), 0068 (renewal audit actions, #127),
 * 0070 (finance report audit action, #270), 0072 (commission statements, #153), 0073 (stored
 * overdue state, #257), 0075 (sales targets, #150) and 0077 (students report, #169)
 * come after it and are rolled back before it: ROLLBACK_0063 runs ROLLBACK_0064 (0077, 0075, 0073, 0072, 0070, 0068, 0067, then
 * 0064) first. ROLLBACK_0061 runs ROLLBACK_0063, so every older chain rolls back 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064,
 * then 0063. A test that re-applies an
 * older migration re-applies REAPPLY_0063 (0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077) last.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0064, ROLLBACK_0064 } from "./rollback-0064";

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
/** Newest first: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, then 0063 (rows cleared). */
export const ROLLBACK_0063 = `${ROLLBACK_0064}\n${CLEAR_0063}\n${DOWN_0063}`;
/** Back after ROLLBACK_0063: 0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077. */
export const REAPPLY_0063 = `${UP_0063}\n${REAPPLY_0064}`;
