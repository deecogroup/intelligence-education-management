/**
 * Rolling back an older migration inside a test: 0171 (receipt PDFs per family sign-in, #591) is the
 * newest migration (journal idx 136, after 0170_user_request_limit, #575), so every older chain rolls
 * it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0170 (tests/db/rollback-0170.ts)
 * runs ROLLBACK_0171 first and REAPPLY_0170 (= UP_0170 + REAPPLY_0171) re-applies it last. Nothing to
 * clear: its down script deletes the portal counters itself and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0171 = readFileSync(path.join(DIR, "down", "0171_portal_request_limit.sql"), "utf8");
export const UP_0171 = readFileSync(path.join(DIR, "0171_portal_request_limit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0171 is the newest migration: its down script alone. */
export const ROLLBACK_0171 = DOWN_0171;
/** Back after ROLLBACK_0171. */
export const REAPPLY_0171 = UP_0171;
