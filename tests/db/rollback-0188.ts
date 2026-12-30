/**
 * Rolling back an older migration inside a test: 0188 (families linked to Zalo on the overview, #514) is the newest
 * migration (journal idx 153, after 0187_zalo_linking), so every older chain rolls it back first: ROLLBACK_0187
 * (tests/db/rollback-0187.ts) runs ROLLBACK_0188 first and REAPPLY_0187 re-applies it last. One function, no data:
 * nothing to clear.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0188 = readFileSync(path.join(DIR, "down", "0188_zalo_linked_students.sql"), "utf8");
export const UP_0188 = readFileSync(path.join(DIR, "0188_zalo_linked_students.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0188 is the newest migration: its down script alone. */
export const ROLLBACK_0188 = `SET CONSTRAINTS ALL IMMEDIATE;\n${DOWN_0188}`;
/** Back after ROLLBACK_0188. */
export const REAPPLY_0188 = UP_0188;
