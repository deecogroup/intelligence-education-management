/**
 * Rolling back an older migration inside a test: 0187 (absence conversations, #136) is the newest migration
 * (journal idx 152, after 0186_inbound_zalo), so every older chain rolls it back first: ROLLBACK_0186
 * (tests/db/rollback-0186.ts) runs ROLLBACK_0187 first and REAPPLY_0186 re-applies it last.
 * Deferred constraint checks run first: the down script alters message, inbound_message and absence_conversation.
 * Nothing to clear: the seed writes no message of the new type and no conversation waiting for an answer.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0187 = readFileSync(path.join(DIR, "down", "0187_absence_conversations.sql"), "utf8");
export const UP_0187 = readFileSync(path.join(DIR, "0187_absence_conversations.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0187 is the newest migration: its down script alone. */
export const ROLLBACK_0187 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0187}`;
/** Back after ROLLBACK_0187. */
export const REAPPLY_0187 = UP_0187;
