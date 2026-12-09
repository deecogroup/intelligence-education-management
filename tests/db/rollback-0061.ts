/**
 * Rolling back a migration older than 0061 inside a test: 0061 (lead assignment, #109) adds the
 * lead.assigned audit action, and its down script restores 0060's audit action list (= 0059's), so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * lead.assigned entries exist, so they are cleared first (owner role, inside the test's
 * rolled-back transaction). 0063 (renewals, #115; tests/db/rollback-0063.ts), 0064 (commission
 * reversal fix, #264) and 0065 (renewal audit actions, #127) come after it and are rolled back
 * before it: ROLLBACK_0061 runs ROLLBACK_0063, which runs ROLLBACK_0064, which runs ROLLBACK_0065
 * first. A test that re-applies UP_0061 to get back to the state before re-applies UP_0063,
 * UP_0064, then UP_0065, after it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0063 } from "./rollback-0063";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0061 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'lead.assigned';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0061 = readFileSync(path.join(DIR, "down", "0061_lead_assigned_audit.sql"), "utf8");
export const UP_0061 = readFileSync(path.join(DIR, "0061_lead_assigned_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0065, 0064, 0063, then 0061 (entries cleared). */
export const ROLLBACK_0061 = `${ROLLBACK_0063}\n${CLEAR_0061}\n${DOWN_0061}`;
