/**
 * Rolling back an older migration inside a test: 0139 (renewal reminders, #128: the reminder job's
 * list app_renewal_reminders_due, the price inputs app_renewal_offer_inputs, the "no longer due"
 * rule and portal links of renewal reminders in app_message_render_values and
 * app_portal_link_create, the trigger counting sent reminders on the renewal, the owner-role read
 * twins of course_fee, promotion and promotion_branch, the index renewal_tenant_open_idx and the
 * audit action renewal.reminder_previewed) is journal idx 108, after 0138_sibling_early_renewal
 * (#112). 0141 (message templates and approval, #130; tests/db/rollback-0141.ts, idx 109) is newer
 * and replaces message_guard and the audit action list, so ROLLBACK_0139 runs ROLLBACK_0141 first
 * and REAPPLY_0139 (= UP_0139 + REAPPLY_0141) re-applies it last. Every older chain rolls 0139 back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0138 (tests/db/rollback-0138.ts) runs
 * ROLLBACK_0139 first and REAPPLY_0138 (= UP_0138 + REAPPLY_0139) re-applies it last, so 0139 is
 * reached only through 0138 (and every older chain only through 0138's). Its down script refuses
 * while a renewal.reminder_previewed audit entry exists, so CLEAR_0139 removes those first (owner
 * role, inside the test's rolled-back transaction). Pending deferred trigger events (an enrolment
 * inserted earlier in the test: enrolment_renewal_match) are fired first (SET CONSTRAINTS ALL
 * IMMEDIATE, now at the start of ROLLBACK_0141, which runs first); `pnpm db:rollback` runs the down script
 * in a fresh transaction with nothing pending. It restores 0137's app_message_render_values and
 * 0136's app_portal_link_create and app_audit_action_category.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0141, ROLLBACK_0141 } from "./rollback-0141";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0139 = ["renewal.reminder_previewed"] as const;
export const CLEAR_0139 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0139.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0139 = readFileSync(path.join(DIR, "down", "0139_renewal_reminders.sql"), "utf8");
export const UP_0139 = readFileSync(path.join(DIR, "0139_renewal_reminders.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/**
 * Newest first: 0141 (ROLLBACK_0141, which fires pending deferred checks first), then 0139's audit
 * entries cleared and its down script.
 */
export const ROLLBACK_0139 = `${ROLLBACK_0141}\n${CLEAR_0139}\n${DOWN_0139}`;
/** Back after ROLLBACK_0139: 0139, then 0141 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0139 = `${UP_0139}\n${REAPPLY_0141}`;
