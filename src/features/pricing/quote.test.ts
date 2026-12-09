import { describe, expect, it } from "vitest";
import type { VndRoundingRule } from "@/lib/money/round-core";
import { computeQuote, promotionValue, type QuotePromotion } from "./quote";

const NEAREST: VndRoundingRule = { unitVnd: 1, mode: "nearest" };
let n = 0;
const promo = (over: Partial<QuotePromotion> = {}): QuotePromotion => ({
  promotionId: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
  name: "Ưu đãi (mẫu)",
  kind: "standard",
  discountType: "percent",
  percentBp: 1000,
  amountVnd: null,
  combinable: true,
  validTo: null,
  usageLimit: null,
  timesUsed: 0,
  ...over,
});
const amount = (v: number, over: Partial<QuotePromotion> = {}) => promo({ discountType: "amount", percentBp: null, amountVnd: v, ...over });
const ok = (r: ReturnType<typeof computeQuote>) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r.quote;
};

describe("promotionValue (rounding rule)", () => {
  const p = promo({ percentBp: 1234 }); // 12.34%
  it.each([
    [1, "nearest", 1_000_050, 123_406],
    [100, "nearest", 1_000_050, 123_400], // 123,406.17 -> 123,400
    [500, "nearest", 1_000_050, 123_500], // 123,406.17 -> 123,500
    [1000, "nearest", 1_000_050, 123_000],
    [1000, "up", 1_000_050, 124_000],
    [1000, "down", 1_000_050, 123_000],
    [500, "up", 1_000_050, 123_500],
    [100, "down", 1_000_050, 123_400],
  ] as const)("unit %i %s on %i gives %i", (unitVnd, mode, list, expected) => {
    expect(promotionValue(list, p, { unitVnd, mode })).toBe(expected);
  });

  it("rounds half up in nearest mode", () => {
    expect(promotionValue(5, promo({ percentBp: 1000 }), NEAREST)).toBe(1); // 0.5 -> 1
    expect(promotionValue(4, promo({ percentBp: 1000 }), NEAREST)).toBe(0); // 0.4 -> 0
  });

  it("never exceeds the list price (amount and percent)", () => {
    expect(promotionValue(300_000, amount(900_000), NEAREST)).toBe(300_000);
    expect(promotionValue(300_000, promo({ percentBp: 10000 }), { unitVnd: 1000, mode: "up" })).toBe(300_000);
    expect(promotionValue(1_500, promo({ percentBp: 9999 }), { unitVnd: 1000, mode: "up" })).toBe(1_500);
  });

  it("an amount is not rounded", () => {
    expect(promotionValue(1_000_000, amount(123_456), { unitVnd: 1000, mode: "down" })).toBe(123_456);
  });

  it("stays within the database cap (ceil to 1,000) in the worst case", () => {
    for (const unitVnd of [1, 100, 500, 1000] as const) {
      for (const mode of ["nearest", "up", "down"] as const) {
        for (const list of [1, 999, 1_000, 1_234_567, 99_999_999]) {
          for (const bp of [1, 333, 2500, 9999, 10000]) {
            const cap = Math.min(Math.ceil((list * bp) / (10000 * 1000)) * 1000, list);
            expect(promotionValue(list, promo({ percentBp: bp }), { unitVnd, mode })).toBeLessThanOrEqual(cap);
          }
        }
      }
    }
  });

  it("is exact for products above 2^53", () => {
    expect(promotionValue(99_999_999_999, promo({ percentBp: 9999 }), NEAREST)).toBe(99_989_999_999);
  });
});

describe("computeQuote", () => {
  it("lists every promotion with its value and no discount when none is ticked", () => {
    const a = promo({ percentBp: 1000 });
    const b = amount(200_000);
    const q = ok(computeQuote({ listPriceVnd: 2_000_000, promotions: [a, b], selectedIds: [], rounding: NEAREST }));
    expect(q.options.map((o) => [o.valueVnd, o.selected, o.disabledReason])).toEqual([
      [200_000, false, null],
      [200_000, false, null],
    ]);
    expect(q.lines).toEqual([]);
    expect(q.discountVnd).toBe(0);
    expect(q.agreedPriceVnd).toBe(2_000_000);
  });

  it("one promotion: final = list - value", () => {
    const a = promo({ percentBp: 1500 });
    const q = ok(computeQuote({ listPriceVnd: 2_000_000, promotions: [a], selectedIds: [a.promotionId], rounding: NEAREST }));
    expect(q.lines).toEqual([{ promotionId: a.promotionId, amountVnd: 300_000 }]);
    expect(q.agreedPriceVnd).toBe(1_700_000);
  });

  it("combinable promotions both work on the list price (no compounding), in list order not ticking order", () => {
    const a = promo({ percentBp: 1000 });
    const b = amount(150_000);
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [b.promotionId, a.promotionId], rounding: NEAREST }));
    expect(q.lines).toEqual([
      { promotionId: a.promotionId, amountVnd: 100_000 },
      { promotionId: b.promotionId, amountVnd: 150_000 },
    ]);
    expect(q.discountVnd).toBe(250_000);
    expect(q.agreedPriceVnd).toBe(750_000);
  });

  it("clamps the last line to what is left and reaches 0, never below", () => {
    const a = amount(700_000);
    const b = amount(700_000);
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [a.promotionId, b.promotionId], rounding: NEAREST }));
    expect(q.lines.map((l) => l.amountVnd)).toEqual([700_000, 300_000]);
    expect(q.agreedPriceVnd).toBe(0);
  });

  it("a third promotion after the price reached 0 is nothing_left (error when selected, disabled otherwise)", () => {
    const a = amount(1_000_000);
    const b = amount(10_000);
    const r = computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [a.promotionId, b.promotionId], rounding: NEAREST });
    expect(r).toEqual({ ok: false, error: "nothing_left", promotionId: b.promotionId });
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [a.promotionId], rounding: NEAREST }));
    expect(q.options[1].disabledReason).toBe("nothing_left");
    expect(q.options[0].disabledReason).toBeNull();
  });

  it("a promotion worth 0 on this price is no_value", () => {
    const a = promo({ percentBp: 1 }); // 0.01% of 1,000 = 0.1 -> 0
    const q = ok(computeQuote({ listPriceVnd: 1_000, promotions: [a], selectedIds: [], rounding: NEAREST }));
    expect(q.options[0].valueVnd).toBe(0);
    expect(q.options[0].disabledReason).toBe("no_value");
    expect(computeQuote({ listPriceVnd: 1_000, promotions: [a], selectedIds: [a.promotionId], rounding: NEAREST })).toEqual({ ok: false, error: "no_value", promotionId: a.promotionId });
  });

  it("a zero list price gives no value to anything", () => {
    const a = promo();
    const q = ok(computeQuote({ listPriceVnd: 0, promotions: [a], selectedIds: [], rounding: NEAREST }));
    expect(q.options[0].disabledReason).toBe("no_value");
    expect(q.agreedPriceVnd).toBe(0);
  });

  describe("combinability", () => {
    it("a non-combinable promotion can be ticked alone, and blocks every other one", () => {
      const solo = promo({ combinable: false });
      const other = promo();
      const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [solo, other], selectedIds: [solo.promotionId], rounding: NEAREST }));
      expect(q.options[0].disabledReason).toBeNull(); // can be unticked
      expect(q.options[1].disabledReason).toBe("not_combinable");
    });

    it("a combinable selection blocks the non-combinable one but not combinable ones", () => {
      const a = promo();
      const solo = promo({ combinable: false });
      const c = promo();
      const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, solo, c], selectedIds: [a.promotionId], rounding: NEAREST }));
      expect(q.options.map((o) => o.disabledReason)).toEqual([null, "not_combinable", null]);
    });

    it("nothing selected: everything can be ticked", () => {
      const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [promo({ combinable: false }), promo({ combinable: false })], selectedIds: [], rounding: NEAREST }));
      expect(q.options.map((o) => o.disabledReason)).toEqual([null, null]);
    });

    it("a selection with a non-combinable promotion among several is refused, naming it", () => {
      const a = promo();
      const solo = promo({ combinable: false });
      expect(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, solo], selectedIds: [a.promotionId, solo.promotionId], rounding: NEAREST })).toEqual({
        ok: false,
        error: "not_combinable",
        promotionId: solo.promotionId,
      });
    });
  });

  describe("other kinds", () => {
    it("sibling and early_renewal are listed as needs_conditions and cannot be selected", () => {
      const s = promo({ kind: "sibling" });
      const e = promo({ kind: "early_renewal" });
      const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [s, e], selectedIds: [], rounding: NEAREST }));
      expect(q.options.map((o) => o.disabledReason)).toEqual(["needs_conditions", "needs_conditions"]);
      expect(computeQuote({ listPriceVnd: 1_000_000, promotions: [s], selectedIds: [s.promotionId], rounding: NEAREST })).toEqual({
        ok: false,
        error: "needs_conditions",
        promotionId: s.promotionId,
      });
    });
  });

  it("an id that is not offered is promotion_unavailable", () => {
    const a = promo();
    const missing = "11111111-1111-4111-8111-111111111111";
    expect(computeQuote({ listPriceVnd: 1_000_000, promotions: [a], selectedIds: [a.promotionId, missing], rounding: NEAREST })).toEqual({
      ok: false,
      error: "promotion_unavailable",
      promotionId: missing,
    });
  });

  it("duplicate ids count once", () => {
    const a = promo({ percentBp: 1000 });
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a], selectedIds: [a.promotionId, a.promotionId], rounding: NEAREST }));
    expect(q.lines).toHaveLength(1);
    expect(q.agreedPriceVnd).toBe(900_000);
  });

  it("rounding unit applies to percent lines and the final price stays an integer", () => {
    const a = promo({ percentBp: 1234 });
    const q = ok(computeQuote({ listPriceVnd: 1_000_050, promotions: [a], selectedIds: [a.promotionId], rounding: { unitVnd: 1000, mode: "up" } }));
    expect(q.lines[0].amountVnd).toBe(124_000);
    expect(q.agreedPriceVnd).toBe(876_050);
    expect(Number.isInteger(q.agreedPriceVnd)).toBe(true);
  });

  it("rejects a bad list price", () => {
    expect(() => computeQuote({ listPriceVnd: -1, promotions: [], selectedIds: [], rounding: NEAREST })).toThrow(RangeError);
    expect(() => computeQuote({ listPriceVnd: 1.5, promotions: [], selectedIds: [], rounding: NEAREST })).toThrow(RangeError);
  });
});
