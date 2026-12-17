/**
 * Rolling back an older migration inside a test: 0152 (consent withdrawal, #175:
 * consent_record.note with its check, the consent_record_staff_note trigger, the owner-role insert
 * rule for an adult student's own portal row, 0009's app_portal_eligible_students with the adult's
 * own withdrawal, the portal definers app_portal_consent_settings and app_portal_change_consent,
 * the internal app_portal_consent_holder and the consent.withdrawn audit action) is the newest
 * migration (journal idx 118, after 0151_manual_discounts, #147; 0150 is not used), so every older
 * chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0151
 * (tests/db/rollback-0151.ts) runs ROLLBACK_0152 first and REAPPLY_0151 (= UP_0151 +
 * REAPPLY_0152) re-applies it last, so 0152 is reached only through 0151 (and every older chain
 * only through 0151's). Its down script refuses while a consent row has a staff note, a portal row
 * was written by a student for themselves, or a consent.withdrawn audit entry exists, so
 * CLEAR_0152 removes them (owner role, FORCE RLS lifted inside the test's rolled-back transaction;
 * consent_record's append-only policies are bypassed the same way). Pending deferred trigger
 * events are fired first (SET CONSTRAINTS ALL IMMEDIATE, moved here from ROLLBACK_0151).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0152 = ["consent.withdrawn"] as const;
export const CLEAR_0152 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0152.map((a) => `'${a}'`).join(", ")});`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE consent_record NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM consent_record WHERE note IS NOT NULL OR (source = 'portal' AND guardian_id IS NULL);`,
  `ALTER TABLE consent_record FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0152 = readFileSync(path.join(DIR, "down", "0152_consent_withdrawal.sql"), "utf8");
export const UP_0152 = readFileSync(path.join(DIR, "0152_consent_withdrawal.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0152 is the newest migration: pending deferred checks fired, its rows cleared, then its down script. */
export const ROLLBACK_0152 = `SET CONSTRAINTS ALL IMMEDIATE;\n${CLEAR_0152}\n${DOWN_0152}`;
/** Back after ROLLBACK_0152 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0152 = UP_0152;
