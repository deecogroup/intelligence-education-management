import "server-only";
import type { Tx } from "@/db";
import { getTenantSettings } from "@/lib/settings/read";

// The one rounding function of every money calculation (defaults row 33; architecture.md
// "Migrated: earned tuition"). Pay, commission, discounts and earned tuition round through here, so
// the same center setting applies everywhere and sums of rounded lines match their totals.

export type VndRoundingRule = { unitVnd: 1 | 100 | 500 | 1000; mode: "nearest" | "up" | "down" };

export const DEFAULT_VND_ROUNDING: VndRoundingRule = { unitVnd: 1, mode: "nearest" };

/**
 * numerator / denominator rounded to a multiple of rule.unitVnd. Exact (bigint: a product such as
 * 999 999 999 999 x 32 767 is above 2^53); `nearest` rounds half up. numerator >= 0, denominator > 0
 * and a safe-integer result, else RangeError.
 */
export function roundVnd(numerator: bigint, denominator: bigint, rule: VndRoundingRule): number {
  if (numerator < BigInt(0)) throw new RangeError("roundVnd: numerator must be >= 0");
  if (denominator <= BigInt(0)) throw new RangeError("roundVnd: denominator must be > 0");
  const unit = BigInt(rule.unitVnd);
  const d = denominator * unit;
  let q: bigint;
  if (rule.mode === "down") q = numerator / d;
  else if (rule.mode === "up") q = (numerator + d - BigInt(1)) / d;
  else q = (BigInt(2) * numerator + d) / (BigInt(2) * d);
  const result = q * unit;
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError("roundVnd: result is not a safe integer");
  return Number(result);
}

/** The center's rule: settings money.rounding_unit_vnd and money.rounding_mode. */
export async function getVndRoundingRule(tx: Tx): Promise<VndRoundingRule> {
  const s = await getTenantSettings(tx, ["money.rounding_unit_vnd", "money.rounding_mode"]);
  return { unitVnd: s["money.rounding_unit_vnd"] as VndRoundingRule["unitVnd"], mode: s["money.rounding_mode"] as VndRoundingRule["mode"] };
}
