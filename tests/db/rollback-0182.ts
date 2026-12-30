/**
 * Rolling back an older migration inside a test: 0182 (app_promotion_conditions_core without JIT, #653) is the
 * newest migration (journal idx 147, after 0181_owner_alert_renewal_end), so every older chain rolls it back
 * first, as `pnpm db:rollback` would (newest first): ROLLBACK_0181 (tests/db/rollback-0181.ts) runs ROLLBACK_0182
 * first and REAPPLY_0181 re-applies it last. Nothing to clear: one function setting only, never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0182 = readFileSync(path.join(DIR, "down", "0182_promotion_conditions_jit_off.sql"), "utf8");
export const UP_0182 = readFileSync(path.join(DIR, "0182_promotion_conditions_jit_off.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0182 is the newest migration: its down script alone. */
export const ROLLBACK_0182 = DOWN_0182;
/** Back after ROLLBACK_0182. */
export const REAPPLY_0182 = UP_0182;
