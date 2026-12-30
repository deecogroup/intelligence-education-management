/**
 * Rolling back an older migration inside a test: 0177 (known costs and teaching margin, #159) is
 * journal idx 143, after 0178_student_custom_fields, which merged first. 0179 (#645; tests/db/rollback-0179.ts)
 * is newer: ROLLBACK_0177 runs ROLLBACK_0179 first and REAPPLY_0177 re-applies it last; ROLLBACK_0178
 * (tests/db/rollback-0178.ts) runs ROLLBACK_0177 first and REAPPLY_0178 re-applies it last. Nothing to clear: it adds three functions, splits
 * one policy and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0179, ROLLBACK_0179 } from "./rollback-0179";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0177 = readFileSync(path.join(DIR, "down", "0177_teaching_margin_costs.sql"), "utf8");
export const UP_0177 = readFileSync(path.join(DIR, "0177_teaching_margin_costs.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0179 is newer: ROLLBACK_0179 first, then 0177's down script. */
export const ROLLBACK_0177 = `${ROLLBACK_0179}\n${DOWN_0177}`;
/** Back after ROLLBACK_0177: 0177, then 0179. */
export const REAPPLY_0177 = `${UP_0177}\n${REAPPLY_0179}`;
