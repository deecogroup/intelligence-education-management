/**
 * Rolling back a migration older than 0061 inside a test: 0061 (lead assignment, #109) adds the
 * lead.assigned audit action, and its down script restores 0060's audit action list (= 0059's), so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * lead.assigned entries exist, so they are cleared first (owner role, inside the test's
 * rolled-back transaction). Eight later migrations come after it and are rolled back before it,
 * newest first: 0077 (students report, #169), 0075 (sales targets, #150), 0073 (stored overdue state, #257), 0072 (commission statements, #153), 0070 (finance report audit action, #270), 0068 (renewal audit actions, #127), 0067 (a student changes branch only by a
 * transfer, #273), 0064 (commission reversal fix, #264) and 0063 (renewals, #115): ROLLBACK_0061
 * runs ROLLBACK_0063 (tests/db/rollback-0063.ts), which runs ROLLBACK_0064 (0077, 0075, 0073, 0072, 0070, 0068, 0067, then 0064)
 * first. REAPPLY_0061 re-applies 0061, 0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077. DOWN_0061 and UP_0061 are
 * 0061's own files only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0063, ROLLBACK_0063 } from "./rollback-0063";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0061 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'lead.assigned';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0061 = readFileSync(path.join(DIR, "down", "0061_lead_assigned_audit.sql"), "utf8");
export const UP_0061 = readFileSync(path.join(DIR, "0061_lead_assigned_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, then 0061 (entries cleared). */
export const ROLLBACK_0061 = `${ROLLBACK_0063}\n${CLEAR_0061}\n${DOWN_0061}`;
/** Back after ROLLBACK_0061: 0061, 0063, 0064, 0067, 0068, 0070, 0072, 0073, 0075, then 0077. */
export const REAPPLY_0061 = `${UP_0061}\n${REAPPLY_0063}`;
