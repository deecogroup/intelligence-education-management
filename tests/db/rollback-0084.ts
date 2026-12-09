/**
 * Rolling back an older migration inside a test: 0084 (price decisions with promotions, #111)
 * replaces enrolment_price_fee_guard (0021) and enrolment_discount_guard (0051) and adds the
 * deferred enrolment_price_agreed_fee check, so it is rolled back first, as `pnpm db:rollback`
 * would (newest first). Journal idx 70, after
 * 0083_commission_kind_tiebreak (0080 and 0081 are not used); 0086 (#76, tests/db/rollback-0086.ts)
 * is newer, so ROLLBACK_0084 runs ROLLBACK_0086 first and REAPPLY_0084 re-applies UP_0084, then
 * REAPPLY_0086. Its down script restores 0021's
 * and 0051's functions verbatim: ROLLBACK_0083 (tests/db/rollback-0083.ts) runs ROLLBACK_0084
 * first and REAPPLY_0083 re-applies REAPPLY_0084 after UP_0083; ROLLBACK_0082 / REAPPLY_0082 use those,
 * and so every older chain. Its down script refuses while a non-owner's revision-1 price with discount lines exists;
 * the seed has none (its prices are the owner's), so nothing needs clearing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0086, ROLLBACK_0086 } from "./rollback-0086";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0084 = readFileSync(path.join(DIR, "down", "0084_promotion_price_decisions.sql"), "utf8");
export const UP_0084 = readFileSync(path.join(DIR, "0084_promotion_price_decisions.sql"), "utf8").replaceAll(
  "--> statement-breakpoint",
  "",
);
/** Newest first: 0086 (ROLLBACK_0086), then 0084 (the seed leaves nothing to clear). */
export const ROLLBACK_0084 = `${ROLLBACK_0086}\n${DOWN_0084}`;
/** Oldest first: 0084, then 0086. */
export const REAPPLY_0084 = `${UP_0084}\n${REAPPLY_0086}`;
