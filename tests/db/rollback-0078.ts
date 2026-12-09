/**
 * Rolling back an older migration inside a test: 0078 (make-up credits from attendance, #125)
 * sets the audit action list (0077's plus makeup_credit.*) and app_audit_action_category (0077's
 * plus makeup_credit.* in `tuition`), adds `cancelled` to the make-up credit lifecycle, replaces
 * 0063's makeup_credit_guard, app_makeup_credit_transition_ok and attendance_makeup_credit_guard,
 * and adds makeup_credit_withheld, so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). It is the newest migration (journal idx 67, after 0077_student_leaving) and its down
 * script restores 0077's list and function and 0063's functions verbatim: ROLLBACK_0077
 * (tests/db/rollback-0077.ts) runs ROLLBACK_0078 first and REAPPLY_0077 re-applies UP_0078 after
 * UP_0077, so every older chain (ROLLBACK_0075, ROLLBACK_0073, ..., ROLLBACK_0063 and older) rolls
 * it back too. Its down script refuses while make-up credit audit entries or cancelled credits
 * exist, so they are cleared first (owner role, inside the test's rolled-back transaction; the
 * attendance mark of a cancelled credit is not touched, the credit row goes). Withheld decisions
 * do not block (the down script drops them with the table); CLEAR_0078 removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0078 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'makeup\\_credit.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE makeup_credit NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM makeup_credit WHERE status = 'cancelled';`,
  `ALTER TABLE makeup_credit FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE makeup_credit_withheld NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM makeup_credit_withheld;`,
  `ALTER TABLE makeup_credit_withheld FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0078 = readFileSync(path.join(DIR, "down", "0078_makeup_credits.sql"), "utf8");
export const UP_0078 = readFileSync(path.join(DIR, "0078_makeup_credits.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0078 is the newest migration (make-up entries, cancelled credits and withheld rows cleared, then its down script). */
export const ROLLBACK_0078 = `${CLEAR_0078}\n${DOWN_0078}`;
