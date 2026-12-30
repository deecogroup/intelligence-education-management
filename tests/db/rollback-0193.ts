/**
 * Rolling back an older migration inside a test: 0193 (families linked to Zalo on the overview, #514) is journal
 * idx 157, after 0192_zalo_link_code_cleanup. 0194 (#185; tests/db/rollback-0194.ts) is newer: ROLLBACK_0193 runs
 * ROLLBACK_0194 first and REAPPLY_0193 re-applies it last. ROLLBACK_0192 (tests/db/rollback-0192.ts) runs ROLLBACK_0193
 * first. Deferred constraint checks run first (in ROLLBACK_0194). One function, no data: nothing to clear.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0194, ROLLBACK_0194 } from "./rollback-0194";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0193 = readFileSync(path.join(DIR, "down", "0193_zalo_linked_students.sql"), "utf8");
export const UP_0193 = readFileSync(path.join(DIR, "0193_zalo_linked_students.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0194 is newer: ROLLBACK_0194 first, then 0193's down script. */
export const ROLLBACK_0193 = `${ROLLBACK_0194}\n${DOWN_0193}`;
/** Back after ROLLBACK_0193: 0193, then 0194. */
export const REAPPLY_0193 = `${UP_0193}\n${REAPPLY_0194}`;
