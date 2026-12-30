/**
 * Rolling back an older migration inside a test: 0192 (clean-up of Zalo link codes, #137) is journal idx 156, after
 * 0191_absence_review. 0194 (#185; tests/db/rollback-0194.ts) is newer: ROLLBACK_0192 runs ROLLBACK_0194 first and
 * REAPPLY_0192 re-applies it last. ROLLBACK_0191 (tests/db/rollback-0191.ts) runs ROLLBACK_0192 first.
 * Deferred constraint checks run first (in ROLLBACK_0194): the down scripts alter tables with pending checks. Nothing to clear: the seed
 * writes no audit entry with the new action.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0194, ROLLBACK_0194 } from "./rollback-0194";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0192 = readFileSync(path.join(DIR, "down", "0192_zalo_link_code_cleanup.sql"), "utf8");
export const UP_0192 = readFileSync(path.join(DIR, "0192_zalo_link_code_cleanup.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0194 is newer: ROLLBACK_0194 first, then 0192's down script. */
export const ROLLBACK_0192 = `${ROLLBACK_0194}\n${DOWN_0192}`;
/** Back after ROLLBACK_0192: 0192, then 0194. */
export const REAPPLY_0192 = `${UP_0192}\n${REAPPLY_0194}`;
