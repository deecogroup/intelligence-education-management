/**
 * Rolling back a migration older than 0057 inside a test: 0057 (commission rule preview, #151)
 * adds functions that return the commission_rule row type and restores 0055's accrual job on the
 * way down, so it is rolled back first, as `pnpm db:rollback` would (newest first). Its down
 * script refuses while commission_rule.* audit entries exist, so they are cleared first (owner
 * role, inside the test's rolled-back transaction). 0059 (lead pipeline, #108) comes after it and
 * is rolled back before it: ROLLBACK_0057 runs ROLLBACK_0059 (tests/db/rollback-0059.ts, which rolls
 * 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061 and 0060 back first) first. A test that re-applies UP_0057 to get back to
 * the state before re-applies UP_0059, then UP_0060 (tests/db/rollback-0060.ts: 0060, 0061, 0063,
 * 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077) after it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0059 } from "./rollback-0059";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0057 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted');`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0057 = readFileSync(path.join(DIR, "down", "0057_commission_rule_preview.sql"), "utf8");
export const UP_0057 = readFileSync(path.join(DIR, "0057_commission_rule_preview.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059 (entries and notes cleared), then 0057 (entries cleared). */
export const ROLLBACK_0057 = `${ROLLBACK_0059}\n${CLEAR_0057}\n${DOWN_0057}`;
