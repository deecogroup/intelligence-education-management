/**
 * Rolling back a migration older than 0059 inside a test: 0059 (lead pipeline, #108) adds three
 * audit actions and lead.note, and its down script restores 0057's audit action list, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * lead.* audit entries exist or a lead has a note, so they are cleared first (owner role, inside
 * the test's rolled-back transaction). 0061 (lead assignment, #109) comes after it and is rolled
 * back before it: ROLLBACK_0059 runs ROLLBACK_0061 (tests/db/rollback-0061.ts) first. A test that
 * re-applies UP_0059 to get back to the state before re-applies UP_0061 after it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0061 } from "./rollback-0061";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0059 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN ('lead.created', 'lead.moved', 'lead.list_viewed');`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE lead NO FORCE ROW LEVEL SECURITY;`,
  `UPDATE lead SET note = NULL WHERE note IS NOT NULL;`,
  `ALTER TABLE lead FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0059 = readFileSync(path.join(DIR, "down", "0059_lead_pipeline.sql"), "utf8");
export const UP_0059 = readFileSync(path.join(DIR, "0059_lead_pipeline.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0061 (entries cleared), then 0059 (entries and notes cleared). */
export const ROLLBACK_0059 = `${ROLLBACK_0061}\n${CLEAR_0059}\n${DOWN_0059}`;
