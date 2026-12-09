/**
 * Rolling back an older migration inside a test: 0087 (pay rates, payroll periods, pay statements
 * and waiting lists, #116) is journal idx 73, after 0086_availability_leave_rooms. 0089 (pay rate
 * pick and pay_rate.* audit actions, #141; tests/db/rollback-0089.ts, idx 74) is newer and its
 * function returns the pay_rate row type, so ROLLBACK_0087 runs ROLLBACK_0089 first (which itself
 * runs ROLLBACK_0090, room bookings #107, idx 75, first, which runs ROLLBACK_0092, #100, idx 76,
 * first, which runs ROLLBACK_0093, #142, idx 77, first, which runs ROLLBACK_0094, #154, idx 78,
 * first) and REAPPLY_0087 (= UP_0087 + REAPPLY_0089, which ends with REAPPLY_0090, REAPPLY_0092,
 * REAPPLY_0093 and REAPPLY_0094) re-applies them last (DOWN_0087 and UP_0087 are 0087's own
 * files only). Every older chain rolls 0087 back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0086 (tests/db/rollback-0086.ts) runs ROLLBACK_0087 first and
 * REAPPLY_0086 re-applies REAPPLY_0087 last; ROLLBACK_0085 / REAPPLY_0085 use those, and every
 * older chain goes through ROLLBACK_0085 / REAPPLY_0085. 0087 changes no earlier object. Its down
 * script refuses while any row of its five tables exists (the seed has some in both centers), so
 * CLEAR_0087 removes them first (owner role, inside the test's rolled-back transaction; the
 * statement and line guards refuse deleting approved rows, so they are disabled around the deletes
 * and enabled again).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0089, ROLLBACK_0089 } from "./rollback-0089";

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
/** Newest first: 0089 (ROLLBACK_0089), then 0087's rows cleared, then its down script. */
export const ROLLBACK_0087 = `${ROLLBACK_0089}\n${CLEAR_0087}\n${DOWN_0087}`;
/** Back after ROLLBACK_0087 (the cleared rows stay gone; the test's transaction is rolled back): 0087, then 0089. */
export const REAPPLY_0087 = `${UP_0087}\n${REAPPLY_0089}`;
