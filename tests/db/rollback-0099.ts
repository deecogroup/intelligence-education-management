/**
 * Rolling back an older migration inside a test: 0099 (pay and commission report, #170:
 * app_pay_report_months, app_commission_report_months and the pay_report.exported /
 * commission_report.exported audit actions) is the newest migration (journal idx 81, after
 * 0097_pay_statement_approve, #143; 0098 is reserved for another thread), so every older chain
 * rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0097
 * (tests/db/rollback-0097.ts) runs ROLLBACK_0099 first and REAPPLY_0097 (= UP_0097 + REAPPLY_0099)
 * re-applies it last, and every older chain goes through them. 0099 changes no table. Its down
 * script restores 0097's audit action list and app_audit_action_category verbatim and refuses
 * while entries of its two actions exist, so CLEAR_0099 removes them first (owner role, inside the
 * test's rolled-back transaction). A test that runs an older down script on its own while 0099 is
 * applied calls dropAuditRowsOutside() (tests/db/audit-rollback.ts) with that script, which
 * removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0099 = ["pay_report.exported", "commission_report.exported"] as const;
export const CLEAR_0099 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0099.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0099 = readFileSync(path.join(DIR, "down", "0099_pay_commission_report.sql"), "utf8");
export const UP_0099 = readFileSync(path.join(DIR, "0099_pay_commission_report.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0099 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0099 = `${CLEAR_0099}\n${DOWN_0099}`;
/** Back after ROLLBACK_0099 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0099 = UP_0099;
