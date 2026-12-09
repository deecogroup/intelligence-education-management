/**
 * Rolling back an older migration inside a test: 0096 (message log, #131; first numbered 0088)
 * re-states the audit action list (0094's plus message.viewed and message.retried; the category
 * function stays 0093's), replaces 0045's message_guard and 0030's message_update, adds the retry
 * and masked-phone columns of `message` and changes the log indexes. It is journal idx 79, after
 * 0094_trial_booking. 0097 (pay statement approval, #143; tests/db/rollback-0097.ts, idx 80) is
 * newer and sets the audit action list on top of 0096's, so ROLLBACK_0096 runs ROLLBACK_0097 first
 * and REAPPLY_0096 (= UP_0096 + REAPPLY_0097) re-applies it last (DOWN_0096 and UP_0096 are 0096's
 * own files only). Every older chain rolls them back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0094 (tests/db/rollback-0094.ts) runs
 * ROLLBACK_0096 first and REAPPLY_0094 (= UP_0094 + REAPPLY_0096) re-applies it last; every older
 * chain goes through ROLLBACK_0094 / REAPPLY_0094 (ROLLBACK_0093 runs ROLLBACK_0094 first, and so
 * on). Its down script restores 0094's audit action list verbatim and refuses while
 * message.viewed / message.retried entries or retried messages exist, so CLEAR_0096 removes them
 * first (owner role, inside the test's rolled-back transaction). A test that runs DOWN_0096 on its
 * own calls dropAuditRowsOutside(tx, DOWN_0096) (tests/db/audit-rollback.ts) instead of
 * CLEAR_0096's audit delete (and, while 0097 is applied, removes 0097's entries the same way:
 * DOWN_0096 restores 0094's audit action list, which lacks them).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0097, ROLLBACK_0097 } from "./rollback-0097";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0096 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN ('message.viewed', 'message.retried');`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE retried_at IS NOT NULL;`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0096 = readFileSync(path.join(DIR, "down", "0096_message_log.sql"), "utf8");
export const UP_0096 = readFileSync(path.join(DIR, "0096_message_log.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0097 (ROLLBACK_0097), then 0096's entries and retried messages cleared, then its down script. */
export const ROLLBACK_0096 = `${ROLLBACK_0097}\n${CLEAR_0096}\n${DOWN_0096}`;
/** Back after ROLLBACK_0096 (the cleared rows stay gone; the test's transaction is rolled back): 0096, then 0097. */
export const REAPPLY_0096 = `${UP_0096}\n${REAPPLY_0097}`;
