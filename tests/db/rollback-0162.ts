/**
 * Rolling back an older migration inside a test: 0162 (provider login of a message channel, #81:
 * message_channel_credential) is the newest migration (journal idx 128, after
 * 0161_analyze_import_tables, #534), so every older chain rolls it back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0161 (tests/db/rollback-0161.ts) runs
 * ROLLBACK_0162 first and REAPPLY_0161 (= UP_0161 + REAPPLY_0162) re-applies it last. Nothing to
 * clear: the seed holds no active login and no message with the new code.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0162 = readFileSync(path.join(DIR, "down", "0162_message_channel_credential.sql"), "utf8");
export const UP_0162 = readFileSync(path.join(DIR, "0162_message_channel_credential.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0162 is the newest migration: its down script. */
export const ROLLBACK_0162 = DOWN_0162;
/** Back after ROLLBACK_0162. */
export const REAPPLY_0162 = UP_0162;
