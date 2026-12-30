/**
 * Rolling back an older migration inside a test: 0191 (absence review queue, #134) is the newest migration
 * (journal idx 155, after 0190_correction_day_counts), so every older chain rolls it back first: ROLLBACK_0190
 * (tests/db/rollback-0190.ts) runs ROLLBACK_0191 first and REAPPLY_0190 re-applies it last.
 * Deferred constraint checks run first: the down script alters audit_log, inbound_message and absence_conversation.
 * Nothing to clear: the seed writes no staff note.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0191 = readFileSync(path.join(DIR, "down", "0191_absence_review.sql"), "utf8");
export const UP_0191 = readFileSync(path.join(DIR, "0191_absence_review.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0191 is the newest migration: its down script alone. */
export const ROLLBACK_0191 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0191}`;
/** Back after ROLLBACK_0191. */
export const REAPPLY_0191 = UP_0191;
