/**
 * Rolling back an older migration inside a test: 0094 (trial lessons, #154; first numbered 0093)
 * is journal idx 78, after 0093_pay_statement_build. 0096 (message log, #131;
 * tests/db/rollback-0096.ts, idx 79) is newer and sets the audit action list on top of 0094's, so
 * ROLLBACK_0094 runs ROLLBACK_0096 first and REAPPLY_0094 (= UP_0094 + REAPPLY_0096) re-applies it
 * last (DOWN_0094 and UP_0094 are 0094's own files only). Every older chain rolls 0096 and 0094
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0093
 * (tests/db/rollback-0093.ts, #142) runs ROLLBACK_0094 first and REAPPLY_0093 re-applies
 * REAPPLY_0094 last; every older chain goes through ROLLBACK_0093 / REAPPLY_0093 (ROLLBACK_0092
 * runs ROLLBACK_0093 first, and so on). 0094 sets the audit action list (0093's plus trial.booked
 * and trial.cancelled; the category function stays 0093's), adds the message type
 * trial_confirmation to the five message CHECKs and redefines five message functions, splits four
 * lead policies into app-role and owner-role twins, adds app_trial_sync_done /
 * app_trial_done_writer, redefines app_class_roster and adds class_enrolment_tenant_class_idx; its
 * down script restores all of that verbatim (the audit list as 0093_pay_statement_build left it).
 * It refuses while a trial.* audit entry or a trial_confirmation message, center template or
 * message setting exists, so CLEAR_0094 removes them first (owner role, inside the test's
 * rolled-back transaction); the built-in trial_confirmation templates are deleted by the down
 * script itself (the template sync writes them again). A test that runs DOWN_0094 on its own calls
 * dropAuditRowsOutside(tx, DOWN_0094) (tests/db/audit-rollback.ts) instead of CLEAR_0094's audit
 * delete (and, while 0096 and 0097 are applied, removes their entries the same way: DOWN_0094
 * restores 0093's audit action list, which lacks them).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0096, ROLLBACK_0096 } from "./rollback-0096";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0094 = [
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
export const DOWN_0094 = readFileSync(path.join(DIR, "down", "0094_trial_booking.sql"), "utf8");
export const UP_0094 = readFileSync(path.join(DIR, "0094_trial_booking.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0096 (ROLLBACK_0096), then 0094's audit entries and messages cleared, then its down script. */
export const ROLLBACK_0094 = `${ROLLBACK_0096}\n${CLEAR_0094}\n${DOWN_0094}`;
/** Back after ROLLBACK_0094 (the cleared rows stay gone; the test's transaction is rolled back): 0094, then 0096. */
export const REAPPLY_0094 = `${UP_0094}\n${REAPPLY_0096}`;
