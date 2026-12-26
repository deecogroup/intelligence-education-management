/**
 * Rolling back an older migration inside a test: 0172 (siblings ranked by enrolment order, #112) is the
 * newest migration (journal idx 137, after 0171_portal_request_limit, #591), so every older chain rolls
 * it back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0171 (tests/db/rollback-0171.ts)
 * runs ROLLBACK_0172 first and REAPPLY_0171 (= UP_0171 + REAPPLY_0172) re-applies it last. Nothing to
 * clear: it replaces one function and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0172 = readFileSync(path.join(DIR, "down", "0172_sibling_enrolment_order.sql"), "utf8");
export const UP_0172 = readFileSync(path.join(DIR, "0172_sibling_enrolment_order.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0172 is the newest migration: its down script alone. */
export const ROLLBACK_0172 = DOWN_0172;
/** Back after ROLLBACK_0172. */
export const REAPPLY_0172 = UP_0172;
