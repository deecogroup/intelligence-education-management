/**
 * Rolling back a migration older than 0061 inside a test: 0061 (lead assignment, #109) adds the
 * lead.assigned audit action, and its down script restores 0060's audit action list (= 0059's), so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * lead.assigned entries exist, so they are cleared first (owner role, inside the test's
 * rolled-back transaction). 0062 (a student changes branch only by a transfer, #273) is newer, so
 * ROLLBACK_0061 runs DOWN_0062 (tests/db/rollback-0062.ts) first and REAPPLY_0061 re-applies
 * UP_0062 after UP_0061. DOWN_0061 and UP_0061 are 0061's own files only.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { DOWN_0062, UP_0062 } from "./rollback-0062";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0061 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action = 'lead.assigned';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0061 = readFileSync(path.join(DIR, "down", "0061_lead_assigned_audit.sql"), "utf8");
export const UP_0061 = readFileSync(path.join(DIR, "0061_lead_assigned_audit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0062, then 0061 (entries cleared). */
export const ROLLBACK_0061 = `${DOWN_0062}\n${CLEAR_0061}\n${DOWN_0061}`;
/** Back after ROLLBACK_0061: 0061, then 0062. */
export const REAPPLY_0061 = `${UP_0061}\n${UP_0062}`;
