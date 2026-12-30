/**
 * Rolling back an older migration inside a test: 0181 (owner alerts count renewals by the end after pauses, #653)
 * is the newest migration (journal idx 146, after 0180_last_lesson_day_renewal_end), so every older chain rolls it
 * back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0180 (tests/db/rollback-0180.ts) runs
 * ROLLBACK_0181 first and REAPPLY_0180 re-applies it last. Nothing to clear: one function only, never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0181 = readFileSync(path.join(DIR, "down", "0181_owner_alert_renewal_end.sql"), "utf8");
export const UP_0181 = readFileSync(path.join(DIR, "0181_owner_alert_renewal_end.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0181 is the newest migration: its down script alone. */
export const ROLLBACK_0181 = DOWN_0181;
/** Back after ROLLBACK_0181. */
export const REAPPLY_0181 = UP_0181;
