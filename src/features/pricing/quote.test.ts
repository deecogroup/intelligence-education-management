import { describe, expect, it } from "vitest";
import type { VndRoundingRule } from "@/lib/money/round-core";
import { autoSelection, computeQuote, promotionValue, type QuoteConditions, type QuotePromotion, type QuoteVoucher } from "./quote";

const NEAREST: VndRoundingRule = { unitVnd: 1, mode: "nearest" };
const NONE: QuoteConditions = { today: "2030-06-15", sibling: null, current: null };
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
  renewalWindowDays: null,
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
    const q = ok(computeQuote({ listPriceVnd: 2_000_000, promotions: [a, b], selectedIds: [], conditions: NONE, rounding: NEAREST }));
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
    const q = ok(computeQuote({ listPriceVnd: 2_000_000, promotions: [a], selectedIds: [a.promotionId], conditions: NONE, rounding: NEAREST }));
    expect(q.lines).toEqual([{ promotionId: a.promotionId, amountVnd: 300_000, conditionEnrolmentId: null, voucherId: null, payBy: null }]);
    expect(q.agreedPriceVnd).toBe(1_700_000);
  });

  it("combinable promotions both work on the list price (no compounding), in list order not ticking order", () => {
    const a = promo({ percentBp: 1000 });
    const b = amount(150_000);
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [b.promotionId, a.promotionId], conditions: NONE, rounding: NEAREST }));
    expect(q.lines).toEqual([
      { promotionId: a.promotionId, amountVnd: 100_000, conditionEnrolmentId: null, voucherId: null, payBy: null },
      { promotionId: b.promotionId, amountVnd: 150_000, conditionEnrolmentId: null, voucherId: null, payBy: null },
    ]);
    expect(q.discountVnd).toBe(250_000);
    expect(q.agreedPriceVnd).toBe(750_000);
  });

  it("clamps the last line to what is left and reaches 0, never below", () => {
    const a = amount(700_000);
    const b = amount(700_000);
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [a.promotionId, b.promotionId], conditions: NONE, rounding: NEAREST }));
    expect(q.lines.map((l) => l.amountVnd)).toEqual([700_000, 300_000]);
    expect(q.agreedPriceVnd).toBe(0);
  });

  it("a third promotion after the price reached 0 is nothing_left (error when selected, disabled otherwise)", () => {
    const a = amount(1_000_000);
    const b = amount(10_000);
    const r = computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [a.promotionId, b.promotionId], conditions: NONE, rounding: NEAREST });
    expect(r).toEqual({ ok: false, error: "nothing_left", promotionId: b.promotionId });
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, b], selectedIds: [a.promotionId], conditions: NONE, rounding: NEAREST }));
    expect(q.options[1].disabledReason).toBe("nothing_left");
    expect(q.options[0].disabledReason).toBeNull();
  });

  it("a promotion worth 0 on this price is no_value", () => {
    const a = promo({ percentBp: 1 }); // 0.01% of 1,000 = 0.1 -> 0
    const q = ok(computeQuote({ listPriceVnd: 1_000, promotions: [a], selectedIds: [], conditions: NONE, rounding: NEAREST }));
    expect(q.options[0].valueVnd).toBe(0);
    expect(q.options[0].disabledReason).toBe("no_value");
    expect(computeQuote({ listPriceVnd: 1_000, promotions: [a], selectedIds: [a.promotionId], conditions: NONE, rounding: NEAREST })).toEqual({ ok: false, error: "no_value", promotionId: a.promotionId });
  });

  it("a zero list price gives no value to anything", () => {
    const a = promo();
    const q = ok(computeQuote({ listPriceVnd: 0, promotions: [a], selectedIds: [], conditions: NONE, rounding: NEAREST }));
    expect(q.options[0].disabledReason).toBe("no_value");
    expect(q.agreedPriceVnd).toBe(0);
  });

  describe("combinability", () => {
    it("a non-combinable promotion can be ticked alone, and blocks every other one", () => {
      const solo = promo({ combinable: false });
      const other = promo();
      const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [solo, other], selectedIds: [solo.promotionId], conditions: NONE, rounding: NEAREST }));
      expect(q.options[0].disabledReason).toBeNull(); // can be unticked
      expect(q.options[1].disabledReason).toBe("not_combinable");
    });

    it("a combinable selection blocks the non-combinable one but not combinable ones", () => {
      const a = promo();
      const solo = promo({ combinable: false });
      const c = promo();
      const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, solo, c], selectedIds: [a.promotionId], conditions: NONE, rounding: NEAREST }));
      expect(q.options.map((o) => o.disabledReason)).toEqual([null, "not_combinable", null]);
    });

    it("nothing selected: everything can be ticked", () => {
      const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [promo({ combinable: false }), promo({ combinable: false })], selectedIds: [], conditions: NONE, rounding: NEAREST }));
      expect(q.options.map((o) => o.disabledReason)).toEqual([null, null]);
    });

    it("a selection with a non-combinable promotion among several is refused, naming it", () => {
      const a = promo();
      const solo = promo({ combinable: false });
      expect(computeQuote({ listPriceVnd: 1_000_000, promotions: [a, solo], selectedIds: [a.promotionId, solo.promotionId], conditions: NONE, rounding: NEAREST })).toEqual({
        ok: false,
        error: "not_combinable",
        promotionId: solo.promotionId,
      });
    });
  });

  describe("conditional kinds (#112)", () => {
    const SIB = { enrolmentId: "e-sib", studentId: "s-sib", studentName: "Em (mẫu)" };
    const CUR = { enrolmentId: "e-cur", endsOn: "2030-06-30", openFrom: null };
    const cond = (over: Partial<QuoteConditions> = {}): QuoteConditions => ({ today: "2030-06-15", sibling: null, current: null, ...over });
    const q = (promotions: QuotePromotion[], selectedIds: string[], conditions: QuoteConditions) =>
      computeQuote({ listPriceVnd: 1_000_000, promotions, selectedIds, conditions, rounding: NEAREST });

    it("sibling: unmet without a sibling, met with one; the line carries the sibling's enrolment", () => {
      const s = promo({ kind: "sibling" });
      const none = ok(q([s], [], cond()));
      expect(none.options[0]).toMatchObject({ disabledReason: "conditions_not_met", automatic: true, condition: null });
      expect(q([s], [s.promotionId], cond())).toEqual({ ok: false, error: "conditions_not_met", promotionId: s.promotionId });
      const met = ok(q([s], [s.promotionId], cond({ sibling: SIB })));
      expect(met.options[0]).toMatchObject({ disabledReason: null, selected: true, condition: { kind: "sibling", studentName: "Em (mẫu)" } });
      expect(met.lines).toEqual([{ promotionId: s.promotionId, amountVnd: 100_000, conditionEnrolmentId: "e-sib", voucherId: null, payBy: null }]);
    });

    it("sibling with a hidden name stays met", () => {
      const s = promo({ kind: "sibling" });
      const met = ok(q([s], [s.promotionId], cond({ sibling: { ...SIB, studentName: null } })));
      expect(met.options[0].condition).toMatchObject({ kind: "sibling", studentName: null });
    });

    it.each([
      ["day before the window opens", "2030-06-19", false],
      ["window opens on", "2030-06-20", true],
      ["inside the window", "2030-06-25", true],
      ["last day", "2030-06-30", true],
      ["day after the end", "2030-07-01", false],
    ])("early renewal (10 days) %s (%s)", (_n, today, met) => {
      const e = promo({ kind: "early_renewal", renewalWindowDays: 10 });
      const r = q([e], [e.promotionId], cond({ today, current: CUR }));
      if (met) {
        const quote = ok(r);
        expect(quote.lines).toEqual([{ promotionId: e.promotionId, amountVnd: 100_000, conditionEnrolmentId: "e-cur", voucherId: null, payBy: "2030-06-30" }]);
        expect(quote.options[0].condition).toEqual({ kind: "early_renewal", enrolmentId: "e-cur", endsOn: "2030-06-30", windowOpensOn: "2030-06-20" });
      } else {
        expect(r).toEqual({ ok: false, error: "conditions_not_met", promotionId: e.promotionId });
        const listed = ok(q([e], [], cond({ today, current: CUR }))).options[0];
        expect(listed.disabledReason).toBe("conditions_not_met");
        expect(listed.condition).toMatchObject({ windowOpensOn: "2030-06-20" }); // reason shown even before the window
      }
    });

    it("early renewal without a current enrolment or a window is not met", () => {
      const e = promo({ kind: "early_renewal", renewalWindowDays: 10 });
      expect(q([e], [e.promotionId], cond()).ok).toBe(false);
      const noWindow = promo({ kind: "early_renewal", renewalWindowDays: null });
      expect(q([noWindow], [noWindow.promotionId], cond({ current: CUR })).ok).toBe(false);
    });

    it("open by the lessons left (#638): met before the promotion's days, up to the last day", () => {
      const e = promo({ kind: "early_renewal", renewalWindowDays: 10 });
      const open = ok(q([e], [e.promotionId], cond({ today: "2030-06-01", current: { ...CUR, openFrom: "2030-06-01" } })));
      expect(open.options[0].condition).toMatchObject({ endsOn: "2030-06-30", windowOpensOn: "2030-06-01" });
      expect(open.lines[0].payBy).toBe("2030-06-30");
      expect(q([e], [e.promotionId], cond({ today: "2030-07-01", current: { ...CUR, openFrom: "2030-06-01" } })).ok).toBe(false);
    });

    it("window arithmetic crosses month and year ends", () => {
      const e = promo({ kind: "early_renewal", renewalWindowDays: 30 });
      const r = ok(q([e], [e.promotionId], cond({ today: "2030-12-15", current: { enrolmentId: "e", endsOn: "2031-01-10", openFrom: null } })));
      expect(r.options[0].condition).toMatchObject({ windowOpensOn: "2030-12-11" });
    });

    describe("autoSelection", () => {
      const auto = (promotions: QuotePromotion[], conditions: QuoteConditions, listPriceVnd = 1_000_000) =>
        autoSelection({ listPriceVnd, promotions, conditions, rounding: NEAREST });
      const both = cond({ sibling: SIB, current: CUR });

      it("never picks a standard promotion or an unmet one", () => {
        const std = promo();
        const s = promo({ kind: "sibling" });
        expect(auto([std, s], cond())).toEqual([]);
        expect(auto([std, s], cond({ sibling: SIB }))).toEqual([s.promotionId]);
      });

      it("combinable pair: both, the larger first", () => {
        const s = promo({ kind: "sibling", percentBp: 500 });
        const e = promo({ kind: "early_renewal", renewalWindowDays: 30, percentBp: 1000 });
        expect(auto([s, e], both)).toEqual([e.promotionId, s.promotionId]);
        const r = ok(q([s, e], auto([s, e], both), both));
        expect(r.agreedPriceVnd).toBe(850_000);
      });

      it("non-combinable: only the larger", () => {
        const s = promo({ kind: "sibling", percentBp: 500, combinable: false });
        const e = promo({ kind: "early_renewal", renewalWindowDays: 30, percentBp: 1000 });
        expect(auto([s, e], both)).toEqual([e.promotionId]);
        const e2 = promo({ kind: "early_renewal", renewalWindowDays: 30, percentBp: 1000, combinable: false });
        const s2 = promo({ kind: "sibling", percentBp: 500 });
        expect(auto([s2, e2], both)).toEqual([e2.promotionId]);
      });

      it("ties keep the promotions order; zero value is skipped; a 100% first leaves nothing for the next", () => {
        const a = promo({ kind: "sibling", percentBp: 1000 });
        const b = promo({ kind: "early_renewal", renewalWindowDays: 30, percentBp: 1000 });
        expect(auto([a, b], both)).toEqual([a.promotionId, b.promotionId]);
        expect(auto([a], both, 1)).toEqual([]);
        const full = promo({ kind: "sibling", percentBp: 10000 });
        expect(auto([full, b], both)).toEqual([full.promotionId]);
      });
    });
  });

  it("an id that is not offered is promotion_unavailable", () => {
    const a = promo();
    const missing = "11111111-1111-4111-8111-111111111111";
    expect(computeQuote({ listPriceVnd: 1_000_000, promotions: [a], selectedIds: [a.promotionId, missing], conditions: NONE, rounding: NEAREST })).toEqual({
      ok: false,
      error: "promotion_unavailable",
      promotionId: missing,
    });
  });

  it("duplicate ids count once", () => {
    const a = promo({ percentBp: 1000 });
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [a], selectedIds: [a.promotionId, a.promotionId], conditions: NONE, rounding: NEAREST }));
    expect(q.lines).toHaveLength(1);
    expect(q.agreedPriceVnd).toBe(900_000);
  });

  it("rounding unit applies to percent lines and the final price stays an integer", () => {
    const a = promo({ percentBp: 1234 });
    const q = ok(computeQuote({ listPriceVnd: 1_000_050, promotions: [a], selectedIds: [a.promotionId], conditions: NONE, rounding: { unitVnd: 1000, mode: "up" } }));
    expect(q.lines[0].amountVnd).toBe(124_000);
    expect(q.agreedPriceVnd).toBe(876_050);
    expect(Number.isInteger(q.agreedPriceVnd)).toBe(true);
  });

  it("rejects a bad list price", () => {
    expect(() => computeQuote({ listPriceVnd: -1, promotions: [], selectedIds: [], conditions: NONE, rounding: NEAREST })).toThrow(RangeError);
    expect(() => computeQuote({ listPriceVnd: 1.5, promotions: [], selectedIds: [], conditions: NONE, rounding: NEAREST })).toThrow(RangeError);
  });
});

describe("computeQuote with vouchers (#148)", () => {
  let v = 0;
  const voucher = (over: Partial<QuoteVoucher> = {}): QuoteVoucher => ({
    voucherId: `00000000-0000-4000-9000-${String(++v).padStart(12, "0")}`,
    code: `HE-MAU-${v}`,
    discountType: "percent",
    percentBp: 1000,
    amountVnd: null,
    expiresOn: "2030-12-31",
    usageLimit: 1,
    usedCount: 0,
    ...over,
  });
  const amountVoucher = (a: number) => voucher({ discountType: "amount", percentBp: null, amountVnd: a });

  it("a percent voucher gives its percent of the list price with the promotion rounding", () => {
    const c = voucher({ percentBp: 1234 });
    const q = ok(computeQuote({ listPriceVnd: 1_000_050, promotions: [], selectedIds: [], vouchers: [c], conditions: NONE, rounding: { unitVnd: 1000, mode: "up" } }));
    expect(q.lines).toEqual([{ promotionId: null, voucherId: c.voucherId, amountVnd: 124_000, conditionEnrolmentId: null, payBy: null }]);
    expect(q.agreedPriceVnd).toBe(876_050);
  });

  it("an amount voucher never gives more than the list price", () => {
    const c = amountVoucher(5_000_000);
    const q = ok(computeQuote({ listPriceVnd: 2_000_000, promotions: [], selectedIds: [], vouchers: [c], conditions: NONE, rounding: NEAREST }));
    expect(q.lines[0].amountVnd).toBe(2_000_000);
    expect(q.agreedPriceVnd).toBe(0);
  });

  it("promotion lines come first, then voucher lines in voucher-id order", () => {
    const p = promo({ percentBp: 1000 });
    const c1 = amountVoucher(50_000);
    const c2 = amountVoucher(70_000);
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [p], selectedIds: [p.promotionId], vouchers: [c2, c1], conditions: NONE, rounding: NEAREST }));
    expect(q.lines.map((l) => l.promotionId ?? l.voucherId)).toEqual([p.promotionId, c1.voucherId, c2.voucherId]);
    expect(q.discountVnd).toBe(220_000);
    expect(q.voucherBlocked).toBe(false);
  });

  it("a voucher is refused next to a selected promotion that is not combinable", () => {
    const p = promo({ combinable: false });
    const c = voucher();
    expect(computeQuote({ listPriceVnd: 1_000_000, promotions: [p], selectedIds: [p.promotionId], vouchers: [c], conditions: NONE, rounding: NEAREST })).toEqual({ ok: false, error: "voucher_not_combinable", voucherId: c.voucherId });
  });

  it("with no voucher a non-combinable selection reports voucherBlocked", () => {
    const p = promo({ combinable: false });
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [p], selectedIds: [p.promotionId], conditions: NONE, rounding: NEAREST }));
    expect(q.voucherBlocked).toBe(true);
  });

  it("a voucher disables the promotions that are not combinable, not the others", () => {
    const solo = promo({ combinable: false });
    const other = promo({ combinable: true });
    const q = ok(computeQuote({ listPriceVnd: 1_000_000, promotions: [solo, other], selectedIds: [], vouchers: [voucher()], conditions: NONE, rounding: NEAREST }));
    expect(q.options.map((o) => o.disabledReason)).toEqual(["not_combinable", null]);
  });

  it("a voucher that gives nothing or finds nothing left is refused", () => {
    const zero = voucher({ percentBp: 1 });
    expect(computeQuote({ listPriceVnd: 100, promotions: [], selectedIds: [], vouchers: [zero], conditions: NONE, rounding: { unitVnd: 1000, mode: "down" } })).toMatchObject({ ok: false, error: "voucher_no_value" });
    const a = amount(1_000_000);
    const c = voucher();
    expect(computeQuote({ listPriceVnd: 1_000_000, promotions: [a], selectedIds: [a.promotionId], vouchers: [c], conditions: NONE, rounding: NEAREST })).toMatchObject({ ok: false, error: "voucher_nothing_left" });
  });
});
