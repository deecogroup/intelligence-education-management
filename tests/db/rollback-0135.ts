/**
 * Rolling back an older migration inside a test: 0135 (class change message, #378: the message
 * type class_change about a class_enrolment, app_class_change_first_session, and 0133's message
 * functions plus class_change) is journal idx 104, after 0133_schedule_notices (#139). Every
 * older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0133 (tests/db/rollback-0133.ts) runs ROLLBACK_0135 first and
 * REAPPLY_0133 (= UP_0133 + REAPPLY_0135) re-applies it last, and every older chain goes through
 * them. 0136 (payment reminders, #119; tests/db/rollback-0136.ts, idx 105) is newer and replaces
 * 0135's app_message_render_values, so ROLLBACK_0135 runs ROLLBACK_0136 first and REAPPLY_0135
 * (= UP_0135 + REAPPLY_0136) re-applies it last. Its down script refuses while a message, a
 * center's template or a message setting of type class_change exists, so CLEAR_0135 removes them first (owner role, inside the test's rolled-back
 * transaction). No audit actions. The down script deletes the built-in class_change templates;
 * re-applying does not write them back (the template sync does, after a real migrate).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0136, ROLLBACK_0136 } from "./rollback-0136";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const CLEAR_0135 = [
  `ALTER TABLE message NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message_template NO FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message_setting NO FORCE ROW LEVEL SECURITY;`,
  `DELETE FROM message WHERE message_type = 'class_change';`,
  `DELETE FROM message_template WHERE message_type = 'class_change';`,
  `DELETE FROM message_setting WHERE message_type = 'class_change';`,
  `ALTER TABLE message_setting FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message_template FORCE ROW LEVEL SECURITY;`,
  `ALTER TABLE message FORCE ROW LEVEL SECURITY;`,
].join("\n");
export const DOWN_0135 = readFileSync(path.join(DIR, "down", "0135_class_change_message.sql"), "utf8");
export const UP_0135 = readFileSync(path.join(DIR, "0135_class_change_message.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0136 (ROLLBACK_0136), then 0135's messages, templates and settings cleared, then its down script. */
export const ROLLBACK_0135 = `${ROLLBACK_0136}\n${CLEAR_0135}\n${DOWN_0135}`;
/** Back after ROLLBACK_0135: 0135, then 0136 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0135 = `${UP_0135}\n${REAPPLY_0136}`;
