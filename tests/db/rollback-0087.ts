/**
 * Rolling back an older migration inside a test: 0087 (pay rates, payroll periods, pay statements
 * and waiting lists, #116) is journal idx 73, after 0086_availability_leave_rooms. 0090 (room
 * bookings, #107; tests/db/rollback-0090.ts, idx 74) is newer, so ROLLBACK_0087 runs ROLLBACK_0090
 * first and REAPPLY_0087 (= UP_0087 + REAPPLY_0090) re-applies it last (0090 touches none of
 * 0087's objects and 0087 none of 0090's; DOWN_0087 and UP_0087 are 0087's own files only). Every
 * older chain rolls 0087 back early, as `pnpm db:rollback` would (newest first): ROLLBACK_0086 (tests/db/rollback-0086.ts) runs ROLLBACK_0087 first and
 * REAPPLY_0086 re-applies REAPPLY_0087 last; ROLLBACK_0085 / REAPPLY_0085 use those, and every
 * older chain goes through ROLLBACK_0085 / REAPPLY_0085. 0087 changes no earlier object. Its down
 * script refuses while any row of its five tables exists (the seed has some in both centers), so
 * CLEAR_0087 removes them first (owner role, inside the test's rolled-back transaction; the
 * statement and line guards refuse deleting approved rows, so they are disabled around the deletes
 * and enabled again).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0090, ROLLBACK_0090 } from "./rollback-0090";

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
/** Newest first: 0090 (ROLLBACK_0090), then 0087's rows cleared, then its down script. */
export const ROLLBACK_0087 = `${ROLLBACK_0090}\n${CLEAR_0087}\n${DOWN_0087}`;
/** Back after ROLLBACK_0087 (the cleared rows stay gone; the test's transaction is rolled back): 0087, then 0090. */
export const REAPPLY_0087 = `${UP_0087}\n${REAPPLY_0090}`;
