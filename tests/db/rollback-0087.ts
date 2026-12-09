/**
 * Rolling back an older migration inside a test: 0087 (pay rates, payroll periods, pay statements
 * and waiting lists, #116) is the newest migration (journal idx 72, after
 * 0085_portal_attendance), so every older chain rolls it back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0085 (tests/db/rollback-0085.ts) runs ROLLBACK_0087 first and
 * REAPPLY_0085 re-applies REAPPLY_0087 last; ROLLBACK_0084 / REAPPLY_0084 use those, then
 * ROLLBACK_0083 / REAPPLY_0083, and every older chain goes through ROLLBACK_0083 / REAPPLY_0083. 0087 changes no earlier object. Its down
 * script refuses while any row of its five tables exists (the seed has some in both centers), so
 * CLEAR_0087 removes them first (owner role, inside the test's rolled-back transaction; the
 * statement and line guards refuse deleting approved rows, so they are disabled around the deletes
 * and enabled again).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

const TABLES = ["pay_statement_line", "pay_statement", "pay_rate", "payroll_period", "waiting_list_entry"];
export const CLEAR_0087 = [
  ...TABLES.map((t) => `ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY;`),
  `ALTER TABLE pay_statement_line DISABLE TRIGGER pay_statement_line_guard;`,
  `ALTER TABLE pay_statement DISABLE TRIGGER pay_statement_guard;`,
  ...TABLES.map((t) => `DELETE FROM ${t};`),
  `ALTER TABLE pay_statement_line ENABLE TRIGGER pay_statement_line_guard;`,
  `ALTER TABLE pay_statement ENABLE TRIGGER pay_statement_guard;`,
  ...TABLES.map((t) => `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY;`),
].join("\n");
export const DOWN_0087 = readFileSync(path.join(DIR, "down", "0087_pay_and_waiting_lists.sql"), "utf8");
export const UP_0087 = readFileSync(path.join(DIR, "0087_pay_and_waiting_lists.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0087 is the newest migration: its rows cleared, then its down script. */
export const ROLLBACK_0087 = `${CLEAR_0087}\n${DOWN_0087}`;
/** Back after ROLLBACK_0087 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0087 = UP_0087;
