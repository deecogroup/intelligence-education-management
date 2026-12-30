/**
 * Rolling back an older migration inside a test: 0191 (absence review queue, #134) is journal idx 155, after
 * 0190_correction_day_counts. 0194 (tests/db/rollback-0194.ts) is newer: ROLLBACK_0191 runs ROLLBACK_0194 first and
 * REAPPLY_0191 re-applies it last. ROLLBACK_0190 (tests/db/rollback-0190.ts) runs ROLLBACK_0191 first and REAPPLY_0190
 * re-applies it last.
 * Deferred constraint checks run first (in ROLLBACK_0194): the down scripts alter audit_log, inbound_message and
 * absence_conversation. Nothing to clear: the seed writes no staff note.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0194, ROLLBACK_0194 } from "./rollback-0194";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0191 = readFileSync(path.join(DIR, "down", "0191_absence_review.sql"), "utf8");
export const UP_0191 = readFileSync(path.join(DIR, "0191_absence_review.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0194 is newer: ROLLBACK_0194 first, then 0191's down script. */
export const ROLLBACK_0191 = `${ROLLBACK_0194}\n${DOWN_0191}`;
/** Back after ROLLBACK_0191: 0191, then 0194. */
export const REAPPLY_0191 = `${UP_0191}\n${REAPPLY_0194}`;
