/**
 * Rolling back an older migration inside a test: 0162 (provider login of a message channel, #81:
 * message_channel_credential) is journal idx 128, after 0161_analyze_import_tables (#534). 0163
 * (schedule notices, #399; tests/db/rollback-0163.ts, idx 129) is newer, so ROLLBACK_0162 runs
 * ROLLBACK_0163 first and REAPPLY_0162 (= UP_0162 + REAPPLY_0163) re-applies it last. Every older
 * chain reaches both through 0161, newest first: ROLLBACK_0161 (tests/db/rollback-0161.ts) runs
 * ROLLBACK_0162 first and REAPPLY_0161 (= UP_0161 + REAPPLY_0162) re-applies it last. Nothing to
 * clear: the seed holds no active login and no message with the new code.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0163, ROLLBACK_0163 } from "./rollback-0163";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0162 = readFileSync(path.join(DIR, "down", "0162_message_channel_credential.sql"), "utf8");
export const UP_0162 = readFileSync(path.join(DIR, "0162_message_channel_credential.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0163 is newer: ROLLBACK_0163 first, then 0162's down script. */
export const ROLLBACK_0162 = `${ROLLBACK_0163}\n${DOWN_0162}`;
/** Back after ROLLBACK_0162: 0162, then 0163. */
export const REAPPLY_0162 = `${UP_0162}\n${REAPPLY_0163}`;
