/**
 * Rolling back an older migration inside a test: 0103 (earned tuition for several month ends,
 * #323: app_earned_tuition_inputs_months) is journal idx 82, after 0099_pay_commission_report
 * (0100 to 0102 are reserved for other threads). 0104 (one-off session changes, #101;
 * tests/db/rollback-0104.ts, idx 83) is newer, so ROLLBACK_0103 runs ROLLBACK_0104 first and
 * REAPPLY_0103 (= UP_0103 + REAPPLY_0104) re-applies it last (DOWN_0103 and UP_0103 are 0103's own
 * files only). Every older chain rolls them back first, as `pnpm db:rollback` would (newest
 * first): ROLLBACK_0099 (tests/db/rollback-0099.ts) runs ROLLBACK_0103 first and REAPPLY_0099
 * (= UP_0099 + REAPPLY_0103) re-applies it last, and every older chain goes through them. 0103
 * changes no table, policy or audit action; its down script only drops the function.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { REAPPLY_0104, ROLLBACK_0104 } from "./rollback-0104";

const DIR = path.resolve(import.meta.dirname, "../../drizzle");

export const DOWN_0103 = readFileSync(path.join(DIR, "down", "0103_earned_tuition_months.sql"), "utf8");
export const UP_0103 = readFileSync(path.join(DIR, "0103_earned_tuition_months.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
/** Newest first: 0104 (ROLLBACK_0104), then 0103's down script. */
export const ROLLBACK_0103 = `${ROLLBACK_0104}\n${DOWN_0103}`;
/** Back after ROLLBACK_0103: 0103, then 0104. */
export const REAPPLY_0103 = `${UP_0103}\n${REAPPLY_0104}`;
