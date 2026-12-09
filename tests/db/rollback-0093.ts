/**
 * Rolling back an older migration inside a test: 0093 (pay statement build and the
 * payroll_period.* / pay_statement.* audit actions, #142; first numbered 0091) is journal idx 77,
 * after 0092_class_clash_override. 0095 (pay statement approval, #143; tests/db/rollback-0095.ts,
 * idx 78) is newer and rebuilds the audit action list and app_audit_action_category on top of
 * 0093's, so ROLLBACK_0093 runs ROLLBACK_0095 first and REAPPLY_0093 (= UP_0093 + REAPPLY_0095)
 * re-applies it last (DOWN_0093 and UP_0093 are 0093's own files only). Every older chain rolls
 * 0093 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0092
 * (tests/db/rollback-0092.ts) runs ROLLBACK_0093 first and REAPPLY_0092 re-applies REAPPLY_0093
 * last, and every older chain goes through them (ROLLBACK_0090 runs ROLLBACK_0092 first,
 * ROLLBACK_0089 runs ROLLBACK_0090 first). 0093 changes no table. Its down script restores 0092's
 * audit action list and app_audit_action_category (0089's, unchanged by 0090 and 0092) verbatim
 * and refuses while entries of its six actions exist, so CLEAR_0093 removes them first (owner
 * role, inside the test's rolled-back transaction). A test that runs an older down script on its
 * own while 0093 is applied calls dropAuditRowsOutside() (tests/db/audit-rollback.ts) with that
 * script, which removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0095, ROLLBACK_0095 } from "./rollback-0095";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0093 = [
  "payroll_period.created",
  "payroll_period.status_changed",
  "payroll_period.deleted",
  "pay_statement.built",
  "pay_statement.rebuilt",
  "pay_statement.discarded",
] as const;
export const CLEAR_0093 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0093.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0093 = readFileSync(path.join(DIR, "down", "0093_pay_statement_build.sql"), "utf8");
export const UP_0093 = readFileSync(path.join(DIR, "0093_pay_statement_build.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0095 (ROLLBACK_0095), then 0093's audit entries cleared, then its down script. */
export const ROLLBACK_0093 = `${ROLLBACK_0095}\n${CLEAR_0093}\n${DOWN_0093}`;
/** Back after ROLLBACK_0093 (the cleared entries stay gone; the test's transaction is rolled back): 0093, then 0095. */
export const REAPPLY_0093 = `${UP_0093}\n${REAPPLY_0095}`;
