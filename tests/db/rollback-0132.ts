/**
 * Rolling back an older migration inside a test: 0132 (make-up scheduling, #126: the columns
 * class_enrolment.makeup_credit_id and makeup_credit.scheduled_room_booking_id, the lifecycle move
 * used -> available, app_makeup_credit_sync_places, app_makeup_booking_roster / _mark, the release
 * triggers on class_session and room_booking, the sessions-used rule of app_enrolment_sessions_left
 * and the earned-tuition inputs, and four makeup_credit.* audit actions) is the newest migration
 * (journal idx 101, after 0129_db_rule_hardening, #196), so every older chain rolls it back first,
 * as `pnpm db:rollback` would (newest first): ROLLBACK_0129 (tests/db/rollback-0129.ts) runs
 * ROLLBACK_0132 first and REAPPLY_0129 (= UP_0129 + REAPPLY_0132) re-applies it last, and every older
 * chain goes through them, so 0132 is reached only through 0129. Its down script refuses while a
 * #126 audit entry exists, a credit is booked into a room booking or a make-up place names a credit,
 * so CLEAR_0132 removes those first (owner role, inside the test's rolled-back transaction): the
 * audit entries, the bookings of credits (set back to available) and the places' credit links (the
 * places are deleted when unmarked, else unlinked through the owner role's column write).
 * When 0130 / 0131 land before this migration, it rechains after the newest of them (that file's
 * ROLLBACK then runs this one first and its REAPPLY re-applies this one last).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const ACTIONS_0132 = ["makeup_credit.scheduled", "makeup_credit.unscheduled", "makeup_credit.used", "makeup_credit.released"] as const;
export const CLEAR_0132 = [
  `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE makeup_credit NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE class_enrolment NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE attendance NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM audit_log WHERE action IN (${ACTIONS_0132.map((a) => `'${a}'`).join(", ")});`,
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
export const DOWN_0132 = readFileSync(path.join(DIR, "down", "0132_makeup_scheduling.sql"), "utf8");
export const UP_0132 = readFileSync(path.join(DIR, "0132_makeup_scheduling.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0132 is the newest migration: its audit entries, bookings and place links cleared, then its down script. */
export const ROLLBACK_0132 = `${CLEAR_0132}\n${DOWN_0132}`;
/** Back after ROLLBACK_0132 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0132 = UP_0132;
