/**
 * Rolling back a migration older than 0061 inside a test: 0061 (lead assignment, #109) adds the
 * lead.assigned audit action, and its down script restores 0060's audit action list (= 0059's), so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * lead.assigned entries exist, so they are cleared first (owner role, inside the test's
 * rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0061 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'lead.assigned';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0061 = readFileSync(path.join(DIR, "down", "0061_lead_assigned_audit.sql"), "utf8");
export const UP_0061 = readFileSync(path.join(DIR, "0061_lead_assigned_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Clear the entries and run 0061's down script. */
export const ROLLBACK_0061 = `${CLEAR_0061}\n${DOWN_0061}`;
