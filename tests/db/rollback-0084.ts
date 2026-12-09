/**
 * Rolling back an older migration inside a test: 0084 (price decisions with promotions, #111)
 * replaces enrolment_price_fee_guard (0021) and enrolment_discount_guard (0051) and adds the
 * deferred enrolment_price_agreed_fee check, so it is rolled back first, as `pnpm db:rollback`
 * would (newest first). Journal idx 70, after 0083_commission_kind_tiebreak (0080 and 0081 are
 * not used); its down script restores 0021's and 0051's functions verbatim. 0085 (portal
 * attendance, #133; tests/db/rollback-0085.ts, idx 71) and 0086 (availability, leave and room
 * bookings, #76; tests/db/rollback-0086.ts, idx 72) and 0087 (pay and waiting lists, #116; idx 73)
 * are newer, so ROLLBACK_0084 runs ROLLBACK_0085 first (which runs ROLLBACK_0086, which runs
 * ROLLBACK_0087, first) and REAPPLY_0084 (= UP_0084 + REAPPLY_0085, i.e. 0084, 0085, 0086, then
 * 0087) re-applies them (neither touches 0084's objects);
 * DOWN_0084 and UP_0084 are 0084's own files only. ROLLBACK_0083
 * (tests/db/rollback-0083.ts) runs ROLLBACK_0084 first and REAPPLY_0083 re-applies REAPPLY_0084
 * after UP_0083; ROLLBACK_0082 / REAPPLY_0082 use those,
 * and so every older chain. Its down script refuses while a non-owner's revision-1 price with discount lines exists;
 * the seed has none (its prices are the owner's), so nothing needs clearing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0085, ROLLBACK_0085 } from "./rollback-0085";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0084 = readFileSync(path.join(DIR, "down", "0084_promotion_price_decisions.sql"), "utf8");
export const UP_0084 = readFileSync(path.join(DIR, "0084_promotion_price_decisions.sql"), "utf8").replaceAll(
  "--> statement-breakpoint",
  "",
);
/** Newest first: 0086 and 0085 (ROLLBACK_0085), then 0084's down script (the seed leaves nothing to clear). */
export const ROLLBACK_0084 = `${ROLLBACK_0085}\n${DOWN_0084}`;
/** Back after ROLLBACK_0084: 0084, then 0085 and 0086 (REAPPLY_0085). */
export const REAPPLY_0084 = `${UP_0084}\n${REAPPLY_0085}`;
