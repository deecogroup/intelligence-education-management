/**
 * Rolling back a migration older than 0059 inside a test: 0059 (lead pipeline, #108) adds three
 * audit actions and lead.note, and its down script restores 0057's audit action list, so it is
 * rolled back first, as `pnpm db:rollback` would (newest first). Its down script refuses while
 * lead.* audit entries exist or a lead has a note, so they are cleared first (owner role, inside
 * the test's rolled-back transaction). Ten later migrations are rolled back before it, newest
 * first: 0077 (#169), 0075 (#150), 0073 (#257), 0072 (#153), 0070 (#270), 0068 (#127), 0067 (#273), 0064 (#264), 0063 (#115), 0061 (lead assignment, #109) and 0060 (students
 * who left a branch, #167 QA), all through DOWN_0060 in tests/db/rollback-0060.ts. A test that
 * re-applies UP_0059 to get back to the state before re-applies UP_0060 (0060, 0061, 0063, 0064,
 * 0067, 0068, 0070, 0072, 0073, 0075, then 0077) after it.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { DOWN_0060 } from "./rollback-0060";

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
/** Newest first: 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061 (entries cleared), 0060, then 0059 (entries and notes cleared). */
export const ROLLBACK_0059 = `${DOWN_0060}\n${CLEAR_0059}\n${DOWN_0059}`;
