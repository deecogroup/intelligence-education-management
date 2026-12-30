/**
 * Rolling back an older migration inside a test: 0193 (families linked to Zalo on the overview, #514) is the newest
 * migration (journal idx 157, after 0192_zalo_link_code_cleanup), so every older chain rolls it back first: ROLLBACK_0192
 * (tests/db/rollback-0192.ts) runs ROLLBACK_0193 first and REAPPLY_0192 re-applies it last. One function, no data:
 * nothing to clear.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0193 = readFileSync(path.join(DIR, "down", "0193_zalo_linked_students.sql"), "utf8");
export const UP_0193 = readFileSync(path.join(DIR, "0193_zalo_linked_students.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0193 is the newest migration: its down script alone. */
export const ROLLBACK_0193 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0193}`;
/** Back after ROLLBACK_0193. */
export const REAPPLY_0193 = UP_0193;
