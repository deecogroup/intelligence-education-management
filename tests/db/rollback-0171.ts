/**
 * Rolling back an older migration inside a test: 0171 (receipt PDFs per family sign-in, #591) is
 * journal idx 136, after 0170_user_request_limit (#575). 0172 (siblings ranked by enrolment order, #112;
 * tests/db/rollback-0172.ts) is newer: ROLLBACK_0171 runs ROLLBACK_0172 first and REAPPLY_0171
 * (= UP_0171 + REAPPLY_0172) re-applies it last. Every older chain rolls 0171 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0170 (tests/db/rollback-0170.ts)
 * runs ROLLBACK_0171 first and REAPPLY_0170 (= UP_0170 + REAPPLY_0171) re-applies it last. Nothing to
 * clear: its down script deletes the portal counters itself and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0172, ROLLBACK_0172 } from "./rollback-0172";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0171 = readFileSync(path.join(DIR, "down", "0171_portal_request_limit.sql"), "utf8");
export const UP_0171 = readFileSync(path.join(DIR, "0171_portal_request_limit.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0172 is newer: ROLLBACK_0172 first, then 0171's down script. */
export const ROLLBACK_0171 = `${ROLLBACK_0172}\n${DOWN_0171}`;
/** Back after ROLLBACK_0171: 0171, then 0172. */
export const REAPPLY_0171 = `${UP_0171}\n${REAPPLY_0172}`;
