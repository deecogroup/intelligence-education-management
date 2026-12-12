/**
 * Rolling back an older migration inside a test: 0137 (slice C review follow-ups, #450: make-ups
 * released when an enrolment ends, renewal sessions left by 0132's rule, the make-up reminder
 * shifted with a same-day move, the substitute kept to the owner and branch managers, and the
 * leave preview limited to the caller's branches) is journal idx 106, after 0136_payment_reminders
 * (#119). 0138 (sibling and early-renewal discounts, #112; tests/db/rollback-0138.ts, idx 107) is
 * newer, so ROLLBACK_0137 runs ROLLBACK_0138 first and REAPPLY_0137 (= UP_0137 + REAPPLY_0138)
 * re-applies it last. Every older chain rolls 0137 back first, as `pnpm db:rollback` would (newest
 * first): ROLLBACK_0136 (tests/db/rollback-0136.ts) runs ROLLBACK_0137 first and REAPPLY_0136
 * (= UP_0136 + REAPPLY_0137) re-applies it last, and every older chain goes through them (0135's
 * reaches 0137 and 0138 only via 0136). Its down script restores 0136's
 * app_message_render_values. Its down script refuses nothing (no table, column, CHECK, policy
 * or audit action), so there is no CLEAR step. No audit actions.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0138, ROLLBACK_0138 } from "./rollback-0138";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0137 = readFileSync(path.join(DIR, "down", "0137_slice_c_review_fixes.sql"), "utf8");
export const UP_0137 = readFileSync(path.join(DIR, "0137_slice_c_review_fixes.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0138 (ROLLBACK_0138), then 0137's down script. */
export const ROLLBACK_0137 = `${ROLLBACK_0138}\n${DOWN_0137}`;
/** Back after ROLLBACK_0137: 0137, then 0138. */
export const REAPPLY_0137 = `${UP_0137}\n${REAPPLY_0138}`;
