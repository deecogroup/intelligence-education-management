/**
 * Rolling back an older migration inside a test: 0172 (siblings ranked by enrolment order, #112) is
 * journal idx 137, after 0171_portal_request_limit (#591). 0173 (import of teachers, rooms and classes,
 * #177; tests/db/rollback-0173.ts) is newer: ROLLBACK_0172 runs ROLLBACK_0173 first and REAPPLY_0172
 * (= UP_0172 + REAPPLY_0173) re-applies it last. Every older chain rolls 0172 back first, as `pnpm db:rollback` would (newest first): ROLLBACK_0171 (tests/db/rollback-0171.ts)
 * runs ROLLBACK_0172 first and REAPPLY_0171 (= UP_0171 + REAPPLY_0172) re-applies it last. Nothing to
 * clear: it replaces one function and never refuses.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0173, ROLLBACK_0173 } from "./rollback-0173";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0172 = readFileSync(path.join(DIR, "down", "0172_sibling_enrolment_order.sql"), "utf8");
export const UP_0172 = readFileSync(path.join(DIR, "0172_sibling_enrolment_order.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** 0173 is newer: ROLLBACK_0173 first, then 0172's down script. */
export const ROLLBACK_0172 = `${ROLLBACK_0173}\n${DOWN_0172}`;
/** Back after ROLLBACK_0172: 0172, then 0173. */
export const REAPPLY_0172 = `${UP_0172}\n${REAPPLY_0173}`;
