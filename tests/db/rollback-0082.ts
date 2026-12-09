/**
 * Rolling back an older migration inside a test: 0082 (make-up credits from attendance, #125)
 * sets the audit action list (0079's plus makeup_credit.*) and app_audit_action_category (0079's
 * plus makeup_credit.* in `tuition`), adds `cancelled` to the make-up credit lifecycle, replaces
 * 0063's makeup_credit_guard, app_makeup_credit_transition_ok and attendance_makeup_credit_guard,
 * and adds makeup_credit_withheld, so it is rolled back first, as `pnpm db:rollback` would (newest
 * first). Journal idx 68, after 0079_promotions; its down script restores 0079's list and
 * function and 0063's functions verbatim. 0084 (price decisions with promotions, #111;
 * tests/db/rollback-0084.ts, idx 69) is newer: ROLLBACK_0082 runs ROLLBACK_0084 first and
 * REAPPLY_0082 re-applies UP_0084 after UP_0082 (0084 touches none of 0082's objects, so a test
 * may still run DOWN_0082 / UP_0082 on their own). ROLLBACK_0079 (tests/db/rollback-0079.ts) runs
 * ROLLBACK_0082 first and REAPPLY_0079 re-applies REAPPLY_0082 after UP_0079; ROLLBACK_0077 /
 * REAPPLY_0077 use those, so every older chain (ROLLBACK_0075,
 * ROLLBACK_0073, ..., ROLLBACK_0063 and older) rolls it back too. Its down script refuses while
 * make-up credit audit entries or cancelled credits exist, so they are cleared first (owner role,
 * inside the test's rolled-back transaction; the attendance mark of a cancelled credit is not
 * touched, the credit row goes). Withheld decisions do not block (the down script drops them with
 * the table); CLEAR_0082 removes them too.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { ROLLBACK_0084, UP_0084 } from "./rollback-0084";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0082 = [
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
export const DOWN_0082 = readFileSync(path.join(DIR, "down", "0082_makeup_credits.sql"), "utf8");
export const UP_0082 = readFileSync(path.join(DIR, "0082_makeup_credits.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0084, then 0082 (make-up entries, cancelled credits and withheld rows cleared, then its down script). */
export const ROLLBACK_0082 = `${ROLLBACK_0084}\n${CLEAR_0082}\n${DOWN_0082}`;
/** Back after ROLLBACK_0082: 0082, then 0084. */
export const REAPPLY_0082 = `${UP_0082}\n${UP_0084}`;
