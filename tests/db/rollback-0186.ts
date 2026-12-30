/**
 * Rolling back an older migration inside a test: 0186 (incoming Zalo messages, #135) is the newest migration
 * (journal idx 151, after 0185_platform_actor_closed), so every older chain rolls it back first:
 * ROLLBACK_0185 (tests/db/rollback-0185.ts) runs ROLLBACK_0186 first and REAPPLY_0185 re-applies it last.
 * Deferred constraint checks run first: the down script alters audit_log and guardian. Nothing to clear:
 * the seed writes no audit entry with the new actions; its links go with the table.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0186 = readFileSync(path.join(DIR, "down", "0186_inbound_zalo.sql"), "utf8");
export const UP_0186 = readFileSync(path.join(DIR, "0186_inbound_zalo.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0186 is the newest migration: its down script alone. */
export const ROLLBACK_0186 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0186}`;
/** Back after ROLLBACK_0186. */
export const REAPPLY_0186 = UP_0186;
