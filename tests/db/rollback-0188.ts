/**
 * Rolling back an older migration inside a test: 0188 (absence conversations, #136) is journal idx 153,
 * after 0187_zalo_linking. 0189 (tests/db/rollback-0189.ts) is newer: ROLLBACK_0188 runs ROLLBACK_0189 first and
 * REAPPLY_0188 re-applies it last. ROLLBACK_0187 (tests/db/rollback-0187.ts) runs ROLLBACK_0188 first.
 * Deferred constraint checks run first (in ROLLBACK_0189): the down script alters message, inbound_message and absence_conversation.
 * Nothing to clear: the seed writes no message of the new type and no conversation waiting for an answer.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0189, ROLLBACK_0189 } from "./rollback-0189";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0188 = readFileSync(path.join(DIR, "down", "0188_absence_conversations.sql"), "utf8");
export const UP_0188 = readFileSync(path.join(DIR, "0188_absence_conversations.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0189 is newer: ROLLBACK_0189 first, then 0188's down script. */
export const ROLLBACK_0188 = `${ROLLBACK_0189}\n${DOWN_0188}`;
/** Back after ROLLBACK_0188: 0188, then 0189. */
export const REAPPLY_0188 = `${UP_0188}\n${REAPPLY_0189}`;
