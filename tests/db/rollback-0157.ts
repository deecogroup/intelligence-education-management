/**
 * Rolling back an older migration inside a test: 0157 (pay and commission report per person,
 * #414: app_pay_report_people, app_commission_report_people, the setting readers
 * app_pay_report_people_roles / app_commission_report_people_roles and the
 * pay_report.people_viewed / commission_report.people_viewed audit actions) is journal idx 123,
 * after 0156_portal_sign_in_index (#158). 0158 (manual discount follow-ups, #487-#489;
 * tests/db/rollback-0158.ts, idx 124) is newer, so ROLLBACK_0157 runs ROLLBACK_0158 first and
 * REAPPLY_0157 (= UP_0157 + REAPPLY_0158) re-applies it last. Every older chain rolls 0157 back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0156
 * (tests/db/rollback-0156.ts) runs ROLLBACK_0157 first and REAPPLY_0156 (= UP_0156 +
 * REAPPLY_0157) re-applies it last, so 0157 is reached only through 0156 (and every older chain
 * only through 0156's). 0157 changes no table. Its down script restores 0151's
 * app_audit_action_category and 0154's audit action list verbatim and refuses while entries of
 * its two actions exist, so CLEAR_0157 removes them first (owner role, inside the test's
 * rolled-back transaction). A test that runs an older down script on its own while 0157 is
 * applied calls dropAuditRowsOutside() (tests/db/audit-rollback.ts) with that script, which
 * removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0158, ROLLBACK_0158 } from "./rollback-0158";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0157 = ["pay_report.people_viewed", "commission_report.people_viewed"] as const;
export const CLEAR_0157 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0157.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0157 = readFileSync(path.join(DIR, "down", "0157_pay_commission_report_people.sql"), "utf8");
export const UP_0157 = readFileSync(path.join(DIR, "0157_pay_commission_report_people.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0158 is newer: ROLLBACK_0158 first, then 0157's audit entries cleared and its down script. */
export const ROLLBACK_0157 = `${ROLLBACK_0158}\n${CLEAR_0157}\n${DOWN_0157}`;
/** Back after ROLLBACK_0157: 0157, then 0158 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0157 = `${UP_0157}\n${REAPPLY_0158}`;
