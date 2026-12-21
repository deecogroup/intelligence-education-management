/**
 * Rolling back an older migration inside a test: 0154 (consent withdrawal, #175:
 * consent_record.note with its check, the consent_record_staff_note trigger, the owner-role insert
 * rule for an adult student's own portal row, 0009's app_portal_eligible_students with the adult's
 * own withdrawal, the portal definers app_portal_consent_settings and app_portal_change_consent,
 * the internal app_portal_consent_holder and the consent.withdrawn audit action) is journal idx
 * 120, after 0153_record_merge (#171). 0155 (owner alerts, #161; tests/db/rollback-0155.ts, idx
 * 121) is newer, so ROLLBACK_0154 runs ROLLBACK_0155 first (which fires pending deferred checks
 * first) and REAPPLY_0154 (= UP_0154 + REAPPLY_0155) re-applies it last. Every older chain rolls
 * 0154 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0153 (tests/db/rollback-0153.ts) runs
 * ROLLBACK_0154 first and REAPPLY_0153 (= UP_0153 + REAPPLY_0154) re-applies it last, so 0154 is
 * reached only through 0153 (and every older chain only through 0153's). Its down script refuses while a consent row has a
 * staff note, a portal row was written by a student for themselves, or a consent.withdrawn audit
 * entry exists, so CLEAR_0154 removes them (owner role, FORCE RLS lifted inside the test's
 * rolled-back transaction; consent_record's append-only policies are bypassed the same way).
 * Pending deferred trigger events are fired first by ROLLBACK_0155 (SET CONSTRAINTS ALL IMMEDIATE,
 * moved there from here).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0155, ROLLBACK_0155 } from "./rollback-0155";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0154 = ["consent.withdrawn"] as const;
export const CLEAR_0154 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0154.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE consent_record NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM consent_record WHERE note IS NOT NULL OR (source = 'portal' AND guardian_id IS NULL);`,
  `ALTER TABLE consent_record FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0154 = readFileSync(path.join(DIR, "down", "0154_consent_withdrawal.sql"), "utf8");
export const UP_0154 = readFileSync(path.join(DIR, "0154_consent_withdrawal.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0155 is newer: ROLLBACK_0155 first (it fires pending deferred checks), 0154's rows cleared, then its down script. */
export const ROLLBACK_0154 = `${ROLLBACK_0155}\n${CLEAR_0154}\n${DOWN_0154}`;
/** Back after ROLLBACK_0154 (the cleared rows stay gone; the test's transaction is rolled back): 0154, then 0155. */
export const REAPPLY_0154 = `${UP_0154}\n${REAPPLY_0155}`;
