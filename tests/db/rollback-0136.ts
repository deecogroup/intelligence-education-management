/**
 * Rolling back an older migration inside a test: 0136 (payment reminders and overdue escalation,
 * #119: follow_up_task.escalated_at, the reminder and escalation definers, the tuition values of
 * app_message_render_values, the portal links of the two tuition reminders, the notification kind
 * tuition.overdue_escalated and the audit actions follow_up_task.escalated and
 * message_setting.changed) is journal idx 105, after 0135_class_change_message (#378; 0134 is
 * unused). 0137 (slice C review follow-ups, #450; tests/db/rollback-0137.ts, idx 106) is newer and
 * replaces 0136's app_message_render_values, so ROLLBACK_0136 runs ROLLBACK_0137 first and
 * REAPPLY_0136 (= UP_0136 + REAPPLY_0137) re-applies it last. Every older chain rolls 0136 back
 * first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0135 (tests/db/rollback-0135.ts) runs
 * ROLLBACK_0136 first and REAPPLY_0135 (= UP_0135 + REAPPLY_0136) re-applies it last, and every
 * older chain goes through them, so 0136 (and 0137) are reached only through 0135. Its down script refuses
 * while a follow_up_task.escalated or message_setting.changed audit entry exists, so CLEAR_0136
 * removes those first (owner role, inside the test's rolled-back transaction). Its down script
 * restores 0135's app_message_render_values.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0137, ROLLBACK_0137 } from "./rollback-0137";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0136 = ["follow_up_task.escalated", "message_setting.changed"] as const;
export const CLEAR_0136 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0136.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0136 = readFileSync(path.join(DIR, "down", "0136_payment_reminders.sql"), "utf8");
export const UP_0136 = readFileSync(path.join(DIR, "0136_payment_reminders.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0137 (ROLLBACK_0137), then 0136's audit entries cleared, then its down script. */
export const ROLLBACK_0136 = `${ROLLBACK_0137}\n${CLEAR_0136}\n${DOWN_0136}`;
/** Back after ROLLBACK_0136: 0136, then 0137 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0136 = `${UP_0136}\n${REAPPLY_0137}`;
