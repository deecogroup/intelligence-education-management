/**
 * Rolling back an older migration inside a test: 0177 (known costs and teaching margin, #159) is the newest
 * migration (journal idx 142, after 0176_early_renewal_pause_lessons_left), so every older chain rolls it back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0176 (tests/db/rollback-0176.ts) runs
 * ROLLBACK_0177 first and REAPPLY_0176 re-applies it last. Nothing to clear: it adds three functions, splits
 * one policy and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0177 = readFileSync(path.join(DIR, "down", "0177_teaching_margin_costs.sql"), "utf8");
export const UP_0177 = readFileSync(path.join(DIR, "0177_teaching_margin_costs.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0177 is the newest migration: its down script alone. */
export const ROLLBACK_0177 = DOWN_0177;
/** Back after ROLLBACK_0177. */
export const REAPPLY_0177 = UP_0177;
