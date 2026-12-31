/**
 * Rolling back an older migration inside a test: 0194 (platform support access, #185) is journal idx 158, after
 * 0193_zalo_linked_students. 0195 (#699; tests/db/rollback-0195.ts) is newer: ROLLBACK_0194 runs ROLLBACK_0195 first and
 * REAPPLY_0194 re-applies it last. ROLLBACK_0193 (tests/db/rollback-0193.ts) runs ROLLBACK_0194 first.
 * Deferred constraint checks run first (in ROLLBACK_0195): the down script alters audit_log and notification.
 * Nothing to clear: the seed has no support account, request or entry. Tests that commit visits remove them.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0195, ROLLBACK_0195 } from "./rollback-0195";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0194 = readFileSync(path.join(DIR, "down", "0194_support_access.sql"), "utf8");
export const UP_0194 = readFileSync(path.join(DIR, "0194_support_access.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0195 is newer: ROLLBACK_0195 first, then 0194's down script. */
export const ROLLBACK_0194 = `${ROLLBACK_0195}\n${DOWN_0194}`;
/** Back after ROLLBACK_0194: 0194, then 0195. */
export const REAPPLY_0194 = `${UP_0194}\n${REAPPLY_0195}`;
