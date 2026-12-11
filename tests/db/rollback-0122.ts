/**
 * Rolling back an older migration inside a test: 0122 (waiting list and class opening, #145:
 * waiting_list_entry.offered_at / offered_by, the replaced waiting_list_entry_guard,
 * waiting_list_entry_minimum_notify, the notification kind waiting_list.minimum_reached and entity
 * type class, app_import_used_records with the waiting_list reason, six audit actions) (journal
 * idx 97, after 0121_usage_counts, #182). 0124 (sign-in hardening, #361, idx 98), 0125 (next-level
 * proposal, #146, idx 99), 0129 (database rule hardening, #196, idx 100) and 0130 (staff users
 * follow-ups, #370, idx 101) are newer: ROLLBACK_0122 runs ROLLBACK_0124 (which runs ROLLBACK_0125,
 * which runs ROLLBACK_0129, which runs ROLLBACK_0130, first) and REAPPLY_0122 (= UP_0122 +
 * REAPPLY_0124) re-applies them last. Every older chain rolls it
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0121 (tests/db/rollback-0121.ts)
 * runs ROLLBACK_0122 first and REAPPLY_0121 (= UP_0121 + REAPPLY_0122) re-applies it last, and
 * every older chain (ROLLBACK_0120 and before) goes through them. Its
 * down script refuses while audit entries of the six actions exist, so CLEAR_0122 removes them
 * first (owner role, inside the test's rolled-back transaction); the down script itself deletes
 * the waiting_list.minimum_reached notifications.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0124, ROLLBACK_0124 } from "./rollback-0124";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0122 = [
  "waiting_list.added",
  "waiting_list.withdrawn",
  "waiting_list.offered",
  "waiting_list.offer_cleared",
  "waiting_list.placed",
  "class.opening_confirmed",
] as const;
export const CLEAR_0122 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0122.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0122 = readFileSync(path.join(DIR, "down", "0122_waiting_list_opening.sql"), "utf8");
export const UP_0122 = readFileSync(path.join(DIR, "0122_waiting_list_opening.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0124 (ROLLBACK_0124), then 0122's audit entries cleared and its down script. */
export const ROLLBACK_0122 = `${ROLLBACK_0124}\n${CLEAR_0122}\n${DOWN_0122}`;
/** Back after ROLLBACK_0122: 0122, then 0124 (the cleared entries, notifications and offers stay gone; the test's transaction is rolled back). */
export const REAPPLY_0122 = `${UP_0122}\n${REAPPLY_0124}`;
