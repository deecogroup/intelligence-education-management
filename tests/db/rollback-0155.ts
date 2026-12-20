/**
 * Rolling back an older migration inside a test: 0155 (the partial index on portal sign-in audit
 * entries, #158) is the newest migration (journal idx 121, after 0154_consent_withdrawal, #175), so
 * every older chain rolls it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0154
 * (tests/db/rollback-0154.ts) runs ROLLBACK_0155 first and REAPPLY_0154 (= UP_0154 + REAPPLY_0155)
 * re-applies it last, so 0155 is reached only through 0154 (and every older chain only through
 * 0154's). Index only: nothing to clear, and its down script never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0155 = readFileSync(path.join(DIR, "down", "0155_portal_sign_in_index.sql"), "utf8");
export const UP_0155 = readFileSync(path.join(DIR, "0155_portal_sign_in_index.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0155 is the newest migration: its down script (no rows to clear). */
export const ROLLBACK_0155 = DOWN_0155;
/** Back after ROLLBACK_0155. */
export const REAPPLY_0155 = UP_0155;
