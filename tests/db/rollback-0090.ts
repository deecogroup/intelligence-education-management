/**
 * Rolling back an older migration inside a test: 0090 (room bookings, #107) is journal idx 75,
 * after 0089_pay_rate_pick. 0092 (class.clash_overridden, #100; tests/db/rollback-0092.ts, idx 76)
 * is newer and sets the audit action list on top of 0090's, so ROLLBACK_0090 runs ROLLBACK_0092
 * first and REAPPLY_0090 (= UP_0090 + REAPPLY_0092) re-applies it last (DOWN_0090 and UP_0090 are
 * 0090's own files only). Every older chain rolls 0092 and 0090 back first, as `pnpm db:rollback`
 * would (newest first): ROLLBACK_0089 (tests/db/rollback-0089.ts) runs
 * ROLLBACK_0090 first and REAPPLY_0089 re-applies
 * REAPPLY_0090 last; every older chain goes through ROLLBACK_0089 / REAPPLY_0089 (ROLLBACK_0087
 * runs ROLLBACK_0089 first). 0090 sets the audit action list (0089's plus room_booking.*; the
 * category function stays 0089's), redefines 0086's room_booking_guard (capacity),
 * revokes the app's DELETE on room_booking (dropping 0086's restrictive delete policy) and adds
 * room_booking.people_count; its down script restores all of that verbatim. It refuses while a
 * room_booking.* audit entry exists, so CLEAR_0090 removes them first (owner role, inside the
 * test's rolled-back transaction). Bookings stay (they lose their head count); REAPPLY_0090 gives
 * them 1 again.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0092, ROLLBACK_0092 } from "./rollback-0092";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0090 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action LIKE 'room\\_booking.%';`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0090 = readFileSync(path.join(DIR, "down", "0090_room_bookings.sql"), "utf8");
export const UP_0090 = readFileSync(path.join(DIR, "0090_room_bookings.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0092 (ROLLBACK_0092), then 0090's audit entries cleared, then its down script. */
export const ROLLBACK_0090 = `${ROLLBACK_0092}\n${CLEAR_0090}\n${DOWN_0090}`;
/** Back after ROLLBACK_0090 (the cleared entries stay gone; the test's transaction is rolled back): 0090, then 0092. */
export const REAPPLY_0090 = `${UP_0090}\n${REAPPLY_0092}`;
