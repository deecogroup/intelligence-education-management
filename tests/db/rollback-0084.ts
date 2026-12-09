/**
 * Rolling back an older migration inside a test: 0084 (price decisions with promotions, #111)
 * replaces enrolment_price_fee_guard (0021) and enrolment_discount_guard (0051) and adds the
 * deferred enrolment_price_agreed_fee check, so it is rolled back first, as `pnpm db:rollback`
 * would (newest first). It is the newest migration (journal idx 69, after 0082_makeup_credits;
 * 0080, 0081 and 0083 are not used here) and its down script restores 0021's and 0051's functions
 * verbatim: ROLLBACK_0082 (tests/db/rollback-0082.ts) runs ROLLBACK_0084 first and REAPPLY_0082
 * re-applies UP_0084 after UP_0082; ROLLBACK_0079 / REAPPLY_0079 use those, and so every older
 * chain. Its down script refuses while a non-owner's revision-1 price with discount lines exists;
 * the seed has none (its prices are the owner's), so nothing needs clearing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0084 = readFileSync(path.join(DIR, "down", "0084_promotion_price_decisions.sql"), "utf8");
export const UP_0084 = readFileSync(path.join(DIR, "0084_promotion_price_decisions.sql"), "utf8").replaceAll(
  "--> statement-breakpoint",
  "",
);
/** 0084 is the newest migration (its down script; the seed leaves nothing to clear). */
export const ROLLBACK_0084 = DOWN_0084;
