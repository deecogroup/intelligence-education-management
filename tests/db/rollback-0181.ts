/**
 * Rolling back an older migration inside a test: 0181 (owner alerts count renewals by the end after pauses, #653)
 * is journal idx 146, after 0180_last_lesson_day_renewal_end. 0182 (#653; tests/db/rollback-0182.ts) is newer:
 * ROLLBACK_0181 runs ROLLBACK_0182 first and REAPPLY_0181 re-applies it last; ROLLBACK_0180
 * (tests/db/rollback-0180.ts) runs ROLLBACK_0181 first and REAPPLY_0180 re-applies it last. Nothing to clear: one
 * function only, never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0182, ROLLBACK_0182 } from "./rollback-0182";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0181 = readFileSync(path.join(DIR, "down", "0181_owner_alert_renewal_end.sql"), "utf8");
export const UP_0181 = readFileSync(path.join(DIR, "0181_owner_alert_renewal_end.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0182 is newer: ROLLBACK_0182 first, then 0181's down script. */
export const ROLLBACK_0181 = `${ROLLBACK_0182}\n${DOWN_0181}`;
/** Back after ROLLBACK_0181: 0181, then 0182. */
export const REAPPLY_0181 = `${UP_0181}\n${REAPPLY_0182}`;
