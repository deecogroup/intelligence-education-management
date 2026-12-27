/**
 * Rolling back an older migration inside a test: 0173 (transfers keep the sibling place, no early renewal
 * while paused, #629) is journal idx 138, after 0172_sibling_enrolment_order. 0174 (import of teachers,
 * rooms and classes, #177; tests/db/rollback-0174.ts) is newer: ROLLBACK_0173 runs ROLLBACK_0174 first and
 * REAPPLY_0173 (= UP_0173 + REAPPLY_0174) re-applies it last. Every older chain rolls 0173 back first, as
 * `pnpm db:rollback` would (newest first): ROLLBACK_0172 (tests/db/rollback-0172.ts) runs ROLLBACK_0173
 * first and REAPPLY_0172 (= UP_0172 + REAPPLY_0173) re-applies it last. Nothing to clear for 0173 itself:
 * it replaces one function, adds one and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0174, ROLLBACK_0174 } from "./rollback-0174";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0173 = readFileSync(path.join(DIR, "down", "0173_sibling_transfer_paused_renewal.sql"), "utf8");
export const UP_0173 = readFileSync(path.join(DIR, "0173_sibling_transfer_paused_renewal.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0174 is newer: ROLLBACK_0174 first, then 0173's down script. */
export const ROLLBACK_0173 = `${ROLLBACK_0174}\n${DOWN_0173}`;
/** Back after ROLLBACK_0173: 0173, then 0174. */
export const REAPPLY_0173 = `${UP_0173}\n${REAPPLY_0174}`;
