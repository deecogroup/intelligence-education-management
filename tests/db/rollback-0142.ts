/**
 * Rolling back an older migration inside a test: 0142 (signed portal links of class change
 * messages, #464: app_portal_link_create accepts class_change) is journal idx 110, after
 * 0140_makeup_enrolment_ended_guard (#450 item 1). 0143 (message templates and approval, #130;
 * tests/db/rollback-0143.ts, idx 111) is newer, so ROLLBACK_0142 runs ROLLBACK_0143 first (which
 * fires pending deferred checks first) and REAPPLY_0142 (= UP_0142 + REAPPLY_0143) re-applies it
 * last. Every older chain rolls 0142 back first, as `pnpm db:rollback` would (newest first):
 * ROLLBACK_0140 (tests/db/rollback-0140.ts) runs ROLLBACK_0142 first and REAPPLY_0140 (= UP_0140 +
 * REAPPLY_0142) re-applies it last, so 0142 is reached only through 0140 (and every older chain
 * only through 0140's). Its down script refuses nothing (no table, column, CHECK, policy or audit
 * action), so there is no CLEAR step. `pnpm db:rollback` runs the down script in a fresh
 * transaction with nothing pending. It restores 0139's app_portal_link_create.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0143, ROLLBACK_0143 } from "./rollback-0143";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0142 = readFileSync(path.join(DIR, "down", "0142_portal_link_class_change.sql"), "utf8");
export const UP_0142 = readFileSync(path.join(DIR, "0142_portal_link_class_change.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0143 (ROLLBACK_0143, which fires pending deferred checks first), then 0142's down script. */
export const ROLLBACK_0142 = `${ROLLBACK_0143}\n${DOWN_0142}`;
/** Back after ROLLBACK_0142: 0142, then 0143 (the cleared rows stay gone; the test's transaction is rolled back). */
export const REAPPLY_0142 = `${UP_0142}\n${REAPPLY_0143}`;
