/**
 * Rolling back an older migration inside a test: 0128 (make-up scheduling, #126: the columns
 * class_enrolment.makeup_credit_id and makeup_credit.scheduled_room_booking_id, the lifecycle move
 * used -> available, app_makeup_credit_sync_places, app_makeup_booking_roster / _mark, the release
 * triggers on class_session and room_booking, the sessions-used rule of app_enrolment_sessions_left
 * and the earned-tuition inputs, and four makeup_credit.* audit actions) is the newest migration on
 * main (journal idx 100, after 0125_next_level_proposal, #146), so every older chain rolls it back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0125 (tests/db/rollback-0125.ts) runs
 * ROLLBACK_0128 first and REAPPLY_0125 (= UP_0125 + REAPPLY_0128) re-applies it last, and every older
 * chain goes through them, so 0128 is reached only through 0125. Its down script refuses while a
 * #126 audit entry exists, a credit is booked into a room booking or a make-up place names a credit,
 * so CLEAR_0128 removes those first (owner role, inside the test's rolled-back transaction): the
 * audit entries, the bookings of credits (set back to available) and the places' credit links (the
 * places are deleted when unmarked, else unlinked through the owner role's column write).
 * When 0126 / 0127 land before this migration, it rechains after them (this file then runs the newer
 * ROLLBACK first and its REAPPLY last).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0128 = ["makeup_credit.scheduled", "makeup_credit.unscheduled", "makeup_credit.used", "makeup_credit.released"] as const;
export const CLEAR_0128 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE makeup_credit NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE class_enrolment NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE attendance NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0128.map((a) => `'${a}'`).join(", ")});`,
  // The guard lets only a definer or the system unbook freely; the owner role in no context is
  // neither, so the guard is bypassed for this one cleanup statement.
  `ALTER TABLE makeup_credit DISABLE TRIGGER makeup_credit_guard;`,
  `UPDATE makeup_credit SET status = 'available', scheduled_room_booking_id = NULL, scheduled_at = NULL, scheduled_by = NULL, used_at = NULL WHERE scheduled_room_booking_id IS NOT NULL;`,
  `ALTER TABLE makeup_credit ENABLE TRIGGER makeup_credit_guard;`,
  `DELETE FROM class_enrolment ce WHERE ce.makeup_credit_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.tenant_id = ce.tenant_id AND a.class_enrolment_id = ce.id);`,
  `ALTER TABLE class_enrolment DISABLE TRIGGER class_enrolment_makeup_credit_guard;`,
  `UPDATE class_enrolment SET makeup_credit_id = NULL WHERE makeup_credit_id IS NOT NULL;`,
  `ALTER TABLE class_enrolment ENABLE TRIGGER class_enrolment_makeup_credit_guard;`,
  `ALTER TABLE attendance FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE class_enrolment FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE makeup_credit FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0128 = readFileSync(path.join(DIR, "down", "0128_makeup_scheduling.sql"), "utf8");
export const UP_0128 = readFileSync(path.join(DIR, "0128_makeup_scheduling.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0128 is the newest migration: its audit entries, bookings and place links cleared, then its down script. */
export const ROLLBACK_0128 = `${CLEAR_0128}\n${DOWN_0128}`;
/** Back after ROLLBACK_0128 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0128 = UP_0128;
