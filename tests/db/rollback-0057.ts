/**
 * Rolling back a migration older than 0057 inside a test: 0057 (commission rule preview, #151)
 * adds functions that return the commission_rule row type and restores 0055's accrual job on the
 * way down, so it is rolled back first, as `pnpm db:rollback` would (newest first). Its down
 * script refuses while commission_rule.* audit entries exist, so they are cleared first (owner
 * role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0057 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted');`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0057 = readFileSync(path.join(DIR, "down", "0057_commission_rule_preview.sql"), "utf8");
export const UP_0057 = readFileSync(path.join(DIR, "0057_commission_rule_preview.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Clear the entries and run 0057's down script. */
export const ROLLBACK_0057 = `${CLEAR_0057}\n${DOWN_0057}`;
