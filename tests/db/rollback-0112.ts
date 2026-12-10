/**
 * Rolling back an older migration inside a test: 0112 (staff_message, the staff email queue of
 * #178, ADR 0011 §9; journal idx 87, after 0110_audit_log_viewed; 0111 is held by another
 * branch, and whichever of the two merges second re-chains) is the newest migration, so every
 * older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0110
 * (tests/db/rollback-0110.ts) runs ROLLBACK_0112 first and REAPPLY_0110 (= UP_0110 +
 * REAPPLY_0112) re-applies it last, and every older chain goes through them. Its down script
 * refuses while a staff message is queued or sending, so CLEAR_0112 removes every staff message
 * first (owner role, inside the test's rolled-back transaction).
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0112 = [
  `ALTER TABLE staff_message NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM staff_message;`,
  `ALTER TABLE staff_message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0112 = readFileSync(path.join(DIR, "down", "0112_staff_message.sql"), "utf8");
export const UP_0112 = readFileSync(path.join(DIR, "0112_staff_message.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0112 is the newest migration: its rows cleared, then its down script. */
export const ROLLBACK_0112 = `${CLEAR_0112}\n${DOWN_0112}`;
/** Back after ROLLBACK_0112 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0112 = UP_0112;
