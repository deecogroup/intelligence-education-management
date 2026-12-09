/**
 * Rolling back an older migration inside a test: 0091 (pay statement build and the
 * payroll_period.* / pay_statement.* audit actions, #142) is the newest migration (journal idx 76,
 * after 0090_room_bookings), so every older chain rolls it back first, as `pnpm db:rollback` would
 * (newest first): ROLLBACK_0090 (tests/db/rollback-0090.ts) runs ROLLBACK_0091 first and
 * REAPPLY_0090 re-applies REAPPLY_0091 last, and every older chain goes through them (ROLLBACK_0089
 * runs ROLLBACK_0090 first). 0091 changes no table. Its down script restores 0090's audit action
 * list and app_audit_action_category (0089's, unchanged by 0090) verbatim and refuses while entries of its six actions exist, so CLEAR_0091 removes them first
 * (owner role, inside the test's rolled-back transaction). A test that runs an older down script on
 * its own while 0091 is applied calls dropAuditRowsOutside() (tests/db/audit-rollback.ts) with that
 * script, which removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0091 = [
  "payroll_period.created",
  "payroll_period.status_changed",
  "payroll_period.deleted",
  "pay_statement.built",
  "pay_statement.rebuilt",
  "pay_statement.discarded",
] as const;
export const CLEAR_0091 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0091.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0091 = readFileSync(path.join(DIR, "down", "0091_pay_statement_build.sql"), "utf8");
export const UP_0091 = readFileSync(path.join(DIR, "0091_pay_statement_build.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0091 is the newest migration: its audit entries cleared, then its down script. */
export const ROLLBACK_0091 = `${CLEAR_0091}\n${DOWN_0091}`;
/** Back after ROLLBACK_0091 (the cleared entries stay gone; the test's transaction is rolled back). */
export const REAPPLY_0091 = UP_0091;
