import "server-only";
import type { Tx } from "@/db";
import { getTenantSettings } from "@/lib/settings/read";
import type { VndRoundingRule } from "./round-core";

// The rounding itself lives in ./round-core (no server-only), so the browser can recompute a quote
// with the same function; this module re-exports it and adds the center's rule (a database read).
export { DEFAULT_VND_ROUNDING, roundVnd, type VndRoundingRule } from "./round-core";

/** The center's rule: settings money.rounding_unit_vnd and money.rounding_mode. */
export async function getVndRoundingRule(tx: Tx): Promise<VndRoundingRule> {
  const s = await getTenantSettings(tx, ["money.rounding_unit_vnd", "money.rounding_mode"]);
  return { unitVnd: s["money.rounding_unit_vnd"] as VndRoundingRule["unitVnd"], mode: s["money.rounding_mode"] as VndRoundingRule["mode"] };
}
