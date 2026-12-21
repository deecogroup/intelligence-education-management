/**
 * Rolling back an older migration inside a test: 0156 (the partial index on portal sign-in audit
 * entries, #158) is the newest migration (journal idx 122, after 0155_owner_alerts, #161), so
 * every older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0155
 * (tests/db/rollback-0155.ts) runs ROLLBACK_0156 first and REAPPLY_0155 (= UP_0155 + REAPPLY_0156)
 * re-applies it last, so 0156 is reached only through 0155 (and every older chain only through
 * 0155's). Index only: nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0156 = readFileSync(path.join(DIR, "down", "0156_portal_sign_in_index.sql"), "utf8");
export const UP_0156 = readFileSync(path.join(DIR, "0156_portal_sign_in_index.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0156 is the newest migration: its down script (no rows to clear). */
export const ROLLBACK_0156 = DOWN_0156;
/** Back after ROLLBACK_0156. */
export const REAPPLY_0156 = UP_0156;
