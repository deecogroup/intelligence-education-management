/**
 * Rolling back an older migration inside a test: 0187 (linking families to Zalo, #137) is the newest migration
 * (journal idx 152, after 0186_inbound_zalo), so every older chain rolls it back first:
 * ROLLBACK_0186 (tests/db/rollback-0186.ts) runs ROLLBACK_0187 first and REAPPLY_0186 re-applies it last.
 * Deferred constraint checks run first: the down script alters audit_log, message and guardian. Nothing to
 * clear: the seed writes no audit entry, message, template or setting with the new values; its code goes with the
 * table. Once a test or the seed commits one, clear it here as rollback-0135.ts does.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0187 = readFileSync(path.join(DIR, "down", "0187_zalo_linking.sql"), "utf8");
export const UP_0187 = readFileSync(path.join(DIR, "0187_zalo_linking.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0187 is the newest migration: its down script alone. */
export const ROLLBACK_0187 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0187}`;
/** Back after ROLLBACK_0187. */
export const REAPPLY_0187 = UP_0187;
