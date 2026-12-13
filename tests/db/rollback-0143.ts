/**
 * Rolling back an older migration inside a test: 0143 (message templates and approval, #130: the
 * rules filed on each message, rule_sending_mode / rule_enabled with trigger message_rules_filed;
 * the approval decision columns with message_guard's and message_update's approve / discard
 * transition; the approval queue index; the audit actions message_template.saved,
 * message_template.reset, message.approved and message.discarded) is the newest migration
 * (journal idx 111, after 0142_portal_link_class_change, #464), so every older chain rolls it
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0142 (tests/db/rollback-0142.ts)
 * runs ROLLBACK_0143 first and REAPPLY_0142 (= UP_0142 + REAPPLY_0143) re-applies it last, so 0143
 * is reached only through 0142 (and every older chain, ROLLBACK_0140 and ROLLBACK_0139 included,
 * only through 0142's). Its down script refuses while
 * audit_log holds one of the new actions or a message carries a decision, so CLEAR_0143 removes
 * those entries (owner role, inside the test's rolled-back transaction); a test that decided a
 * message rolls back its own transaction before any chain runs. Pending deferred trigger events
 * (an enrolment inserted earlier in the test: enrolment_renewal_match) are fired first
 * (SET CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0142); `pnpm db:rollback` runs the down
 * script in a fresh transaction with nothing pending. It restores 0096's message_guard and
 * message_update and 0139's audit action list (0140 and 0142 add no audit action).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0143 = ["message_template.saved", "message_template.reset", "message.approved", "message.discarded"] as const;
export const CLEAR_0143 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0143.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0143 = readFileSync(path.join(DIR, "down", "0143_message_templates_approval.sql"), "utf8");
export const UP_0143 = readFileSync(path.join(DIR, "0143_message_templates_approval.sql"), "utf8").replaceAll(
  "--> statement-breakpoint",
  "",
);
/** 0143 is the newest migration: pending deferred checks fired, its audit entries cleared, then its down script. */
export const ROLLBACK_0143 = `SET CONSTRAINTS ALL IMMEDIATE;\n${CLEAR_0143}\n${DOWN_0143}`;
/** Back after ROLLBACK_0143 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0143 = UP_0143;
