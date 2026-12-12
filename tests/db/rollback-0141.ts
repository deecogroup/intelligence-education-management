/**
 * Rolling back an older migration inside a test: 0141 (message templates and approval, #130: the
 * rules filed on each message, rule_sending_mode / rule_enabled with trigger message_rules_filed;
 * the approval decision columns with message_guard's and message_update's approve / discard
 * transition; the approval queue index; the audit actions message_template.saved,
 * message_template.reset, message.approved and message.discarded) is the newest migration
 * (journal idx 109, after 0139_renewal_reminders, #128), so every older chain rolls it back first,
 * as `pnpm db:rollback` would (newest first): ROLLBACK_0139 (tests/db/rollback-0139.ts) runs
 * ROLLBACK_0141 first and REAPPLY_0139 (= UP_0139 + REAPPLY_0141) re-applies it last, so 0141 is
 * reached only through 0139 (and every older chain only through 0139's). 0140 is held by another
 * branch: whichever merges second puts its own file between the two. Its down script refuses while
 * audit_log holds one of the new actions or a message carries a decision, so CLEAR_0141 removes
 * those entries (owner role, inside the test's rolled-back transaction); a test that decided a
 * message rolls back its own transaction before any chain runs. Pending deferred trigger events
 * (an enrolment inserted earlier in the test: enrolment_renewal_match) are fired first
 * (SET CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0139); `pnpm db:rollback` runs the down
 * script in a fresh transaction with nothing pending. It restores 0096's message_guard and
 * message_update and 0139's audit action list.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0141 = ["message_template.saved", "message_template.reset", "message.approved", "message.discarded"] as const;
export const CLEAR_0141 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0141.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0141 = readFileSync(path.join(DIR, "down", "0141_message_templates_approval.sql"), "utf8");
export const UP_0141 = readFileSync(path.join(DIR, "0141_message_templates_approval.sql"), "utf8").replaceAll(
  "--> statement-breakpoint",
  "",
);
/** 0141 is the newest migration: pending deferred checks fired, its audit entries cleared, then its down script. */
export const ROLLBACK_0141 = `SET CONSTRAINTS ALL IMMEDIATE;\n${CLEAR_0141}\n${DOWN_0141}`;
/** Back after ROLLBACK_0141 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0141 = UP_0141;
