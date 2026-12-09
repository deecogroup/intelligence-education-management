/**
 * Rolling back an older migration inside a test: 0093 (trial lessons, #154) is the newest
 * migration (journal idx 77, after 0092_class_clash_override), so every older chain rolls it back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0092 (tests/db/rollback-0092.ts) runs
 * ROLLBACK_0093 first and REAPPLY_0092 re-applies REAPPLY_0093 last; every older chain goes through
 * ROLLBACK_0092 / REAPPLY_0092. 0093 sets the audit action list (0092's plus trial.booked and
 * trial.cancelled; the category function stays 0089's), adds the message type trial_confirmation
 * to the five message CHECKs and redefines five message functions, splits four lead policies into
 * app-role and owner-role twins, adds app_trial_sync_done / app_trial_done_writer, redefines
 * app_class_roster and adds class_enrolment_tenant_class_idx; its down script restores all of that
 * verbatim. It refuses while a trial.* audit entry or a trial_confirmation message, center template
 * or message setting exists, so CLEAR_0093 removes them first (owner role, inside the test's
 * rolled-back transaction); the built-in trial_confirmation templates are deleted by the down
 * script itself (the template sync writes them again). A test that runs DOWN_0093 on its own calls
 * dropAuditRowsOutside(tx, DOWN_0093) (tests/db/audit-rollback.ts) instead of CLEAR_0093's audit
 * delete.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0093 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN ('trial.booked', 'trial.cancelled');`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE message_type = 'trial_confirmation';`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message_template NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message_template WHERE message_type = 'trial_confirmation';`,
  `ALTER TABLE message_template FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message_setting NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message_setting WHERE message_type = 'trial_confirmation';`,
  `ALTER TABLE message_setting FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0093 = readFileSync(path.join(DIR, "down", "0093_trial_booking.sql"), "utf8");
export const UP_0093 = readFileSync(path.join(DIR, "0093_trial_booking.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0093 is the newest migration: its audit entries and messages cleared, then its down script. */
export const ROLLBACK_0093 = `${CLEAR_0093}\n${DOWN_0093}`;
/** Back after ROLLBACK_0093 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0093 = UP_0093;
