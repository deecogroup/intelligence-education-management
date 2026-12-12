/**
 * Rolling back an older migration inside a test: 0134 (payment reminders and overdue escalation,
 * #119: follow_up_task.escalated_at, the reminder and escalation definers, the tuition values of
 * app_message_render_values, the portal links of the two tuition reminders, the notification kind
 * tuition.overdue_escalated and the audit actions follow_up_task.escalated and
 * message_setting.changed) is the newest migration (journal idx 104, after 0133_schedule_notices,
 * #139), so every older chain rolls it back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0133 (tests/db/rollback-0133.ts) runs ROLLBACK_0134 first and REAPPLY_0133 (= UP_0133 +
 * REAPPLY_0134) re-applies it last, and every older chain goes through them, so 0134 is reached
 * only through 0133. Its down script refuses while a follow_up_task.escalated or
 * message_setting.changed audit entry exists, so CLEAR_0134 removes those first (owner role, inside
 * the test's rolled-back transaction). Its down script restores 0133's app_message_render_values.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0134 = ["follow_up_task.escalated", "message_setting.changed"] as const;
export const CLEAR_0134 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0134.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0134 = readFileSync(path.join(DIR, "down", "0134_payment_reminders.sql"), "utf8");
export const UP_0134 = readFileSync(path.join(DIR, "0134_payment_reminders.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0134 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0134 = `${CLEAR_0134}\n${DOWN_0134}`;
/** Back after ROLLBACK_0134 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0134 = UP_0134;
