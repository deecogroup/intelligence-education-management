/**
 * Rolling back an older migration inside a test: 0194 (platform support access, #185) is the newest migration
 * (journal idx 157, after 0192_zalo_link_code_cleanup), so every older chain rolls it back first: ROLLBACK_0192
 * (tests/db/rollback-0192.ts) runs ROLLBACK_0194 first and REAPPLY_0192 re-applies it last.
 * Deferred constraint checks run first: the down script alters audit_log and notification.
 * Nothing to clear: the seed has no support account, request or entry. Tests that commit visits remove them.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0194 = readFileSync(path.join(DIR, "down", "0194_support_access.sql"), "utf8");
export const UP_0194 = readFileSync(path.join(DIR, "0194_support_access.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0194 is the newest migration: its down script alone. */
export const ROLLBACK_0194 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0194}`;
/** Back after ROLLBACK_0194. */
export const REAPPLY_0194 = UP_0194;
