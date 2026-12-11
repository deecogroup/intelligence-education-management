import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import {
  addMonths,
  createRulesSchema,
  emptyRuleDraft,
  formatPercentBp,
  monthChoices,
  monthOf,
  monthParts,
  parsePercentBp,
  parsePreviewDraft,
  parseRuleDraft,
  previewSchema,
} from "./form";

const BRANCH = "00000000-0000-4000-8000-0000000000a1";

describe("percent as typed", () => {
  it("reads up to two decimals as basis points, with a comma or a dot", () => {
    expect(parsePercentBp("5")).toBe(500);
    expect(parsePercentBp("7,5")).toBe(750);
    expect(parsePercentBp("7.25")).toBe(725);
    expect(parsePercentBp(" 12,5 % ")).toBe(1250);
    expect(parsePercentBp("0,01")).toBe(1);
    expect(parsePercentBp("100")).toBe(10000);
  });
  it("refuses zero, more than 100, more than two decimals and text", () => {
    for (const bad of ["0", "0,00", "100,01", "101", "1,234", "", "abc", "-5", "5%%", "1e2", "5,"]) expect(parsePercentBp(bad), bad).toBeNull();
  });
  it("shows basis points as typed in Vietnamese", () => {
    expect(formatPercentBp(1250)).toBe("12,5");
    expect(formatPercentBp(1000)).toBe("10");
    expect(formatPercentBp(725)).toBe("7,25");
    expect(formatPercentBp(1)).toBe("0,01");
    expect(parsePercentBp(formatPercentBp(333))).toBe(333);
  });
});

describe("percent as typed: the boundaries the owner can type (QA, #151)", () => {
  it("accepts 8,25 and 8.25 alike, and 0,01 / 100 / 100,00 / 99,99 as the edges", () => {
    expect(parsePercentBp("8,25")).toBe(825);
    expect(parsePercentBp("8.25")).toBe(825);
    expect(parsePercentBp("8,2")).toBe(820);
    expect(parsePercentBp("08,25")).toBe(825);
    expect(parsePercentBp("8,25%")).toBe(825);
    expect(parsePercentBp("8,25 %")).toBe(825);
    expect(parsePercentBp("100,00")).toBe(10000);
    expect(parsePercentBp("99,99")).toBe(9999);
    // A pasted non-breaking space around the number is whitespace too.
    expect(parsePercentBp("\u00a08,25\u00a0")).toBe(825);
  });
  it("refuses 0, over 100, three decimals (comma or dot) and a thousands separator", () => {
    for (const bad of ["0", "0,0", "0.00", "100,01", "100.5", "150", "1000", "8,250", "8.255", "7,255", "1.000", "8,,25", "8 25", ",5", "٨,٢٥"]) {
      expect(parsePercentBp(bad), bad).toBeNull();
    }
  });
  it("a percent rule draft carries the same verdict, and a tier percent too", () => {
    const rule = (percent: string) => parseRuleDraft({ ...emptyRuleDraft("percent"), percent });
    expect(rule("8,25")).toMatchObject({ ok: true, rule: { percentBp: 825 } });
    expect(rule("8.25")).toMatchObject({ ok: true, rule: { percentBp: 825 } });
    expect(rule("0")).toEqual({ ok: false, errors: { percent: "validation.invalid" } });
    expect(rule("100")).toMatchObject({ ok: true, rule: { percentBp: 10000 } });
    expect(rule("100,01")).toEqual({ ok: false, errors: { percent: "validation.invalid" } });
    expect(rule("8,255")).toEqual({ ok: false, errors: { percent: "validation.invalid" } });
    const tier = (value: string) => parseRuleDraft({ ...emptyRuleDraft("tier_bonus"), tiers: [{ threshold: "10.000.000", mode: "percent", value }] });
    expect(tier("2,5")).toMatchObject({ ok: true, rule: { tiers: [{ percentBp: 250 }] } });
    expect(tier("100,5")).toEqual({ ok: false, errors: { "tier.0.value": "validation.invalid" } });
  });
});

describe("months", () => {
  it("steps over year ends in both directions", () => {
    expect(addMonths("2026-12-01", 1)).toBe("2027-01-01");
    expect(addMonths("2027-01-01", -1)).toBe("2026-12-01");
    expect(addMonths("2026-03-01", -15)).toBe("2024-12-01");
    expect(monthOf("2026-12-17")).toBe("2026-12-01");
    expect(monthParts("2026-02-01")).toEqual({ month: "2", year: "2026" });
    expect(monthChoices("2026-11-01", 3)).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
  });
});

describe("rule drafts", () => {
  it("builds a percent rule with every filter", () => {
    const d = { ...emptyRuleDraft("percent"), percent: "7,5", courseId: BRANCH, enrolmentKind: "renewal" as const };
    expect(parseRuleDraft(d)).toEqual({ ok: true, rule: { kind: "percent", courseId: BRANCH, enrolmentKind: "renewal", percentBp: 750 } });
    expect(parseRuleDraft({ ...d, courseId: "" })).toMatchObject({ ok: true, rule: { courseId: null } });
  });
  it("flags a missing or invalid percent and amount", () => {
    expect(parseRuleDraft(emptyRuleDraft("percent"))).toEqual({ ok: false, errors: { percent: "validation.required" } });
    expect(parseRuleDraft({ ...emptyRuleDraft("percent"), percent: "101" })).toEqual({ ok: false, errors: { percent: "validation.invalid" } });
    expect(parseRuleDraft({ ...emptyRuleDraft("fixed_per_enrolment"), amount: "12,5" })).toEqual({ ok: false, errors: { amount: "validation.invalid" } });
    expect(parseRuleDraft({ ...emptyRuleDraft("fixed_per_enrolment"), amount: "0" })).toEqual({ ok: false, errors: { amount: "validation.invalid" } });
    expect(parseRuleDraft({ ...emptyRuleDraft("fixed_per_enrolment"), amount: "500.000" })).toMatchObject({ ok: true, rule: { amountVnd: 500000 } });
  });
  it("sorts tiers by threshold and refuses a repeated threshold or a missing value", () => {
    const d = {
      ...emptyRuleDraft("tier_bonus"),
      tiers: [
        { threshold: "50.000.000", mode: "amount" as const, value: "2.000.000" },
        { threshold: "20000000", mode: "percent" as const, value: "2" },
      ],
    };
    expect(parseRuleDraft(d)).toEqual({
      ok: true,
      rule: {
        kind: "tier_bonus",
        tiers: [
          { thresholdVnd: 20_000_000, percentBp: 200, amountVnd: null },
          { thresholdVnd: 50_000_000, percentBp: null, amountVnd: 2_000_000 },
        ],
      },
    });
    const bad = { ...d, tiers: [d.tiers[0], { ...d.tiers[0] }, { threshold: "1", mode: "percent" as const, value: "" }] };
    expect(parseRuleDraft(bad)).toEqual({ ok: false, errors: { "tier.1.threshold": "commission_rule.duplicate", "tier.2.value": "validation.required" } });
  });
});

describe("sample payment draft", () => {
  const base = { branchId: BRANCH, month: "2026-12-01", courseId: "", enrolmentKind: "new" as const, amount: "3.000.000", firstPayment: true, revenue: "" };
  it("reads an empty month revenue as the payment itself and no course as another course", () => {
    expect(parsePreviewDraft(base)).toEqual({
      ok: true,
      request: { branchId: BRANCH, month: "2026-12-01", courseId: null, enrolmentKind: "new", amountVnd: 3_000_000, firstPayment: true, monthRevenueVnd: 3_000_000 },
    });
  });
  it("flags a missing amount and an invalid revenue", () => {
    expect(parsePreviewDraft({ ...base, amount: "", revenue: "x" })).toEqual({ ok: false, errors: { amount: "validation.required", revenue: "validation.invalid" } });
  });
});

describe("request schemas", () => {
  const body = { fromMonth: "2026-12-01", branchIds: [BRANCH], rule: { kind: "percent", courseId: null, enrolmentKind: "any", percentBp: 500 } };
  it("accepts a well-formed request and refuses a month that is not a first day, extra keys and out-of-range numbers", () => {
    expect(createRulesSchema.safeParse(body).success).toBe(true);
    expect(createRulesSchema.safeParse({ ...body, fromMonth: "2026-12-15" }).success).toBe(false);
    expect(createRulesSchema.safeParse({ ...body, extra: 1 }).success).toBe(false);
    expect(createRulesSchema.safeParse({ ...body, branchIds: [] }).success).toBe(false);
    expect(createRulesSchema.safeParse({ ...body, rule: { ...body.rule, percentBp: 10001 } }).success).toBe(false);
    expect(createRulesSchema.safeParse({ ...body, rule: { ...body.rule, percentBp: 5.5 } }).success).toBe(false);
    expect(createRulesSchema.safeParse({ ...body, rule: { kind: "fixed_per_enrolment", courseId: null, enrolmentKind: "any", amountVnd: 0 } }).success).toBe(false);
  });
  it("refuses an enrolment kind of `any` in a preview and a negative revenue", () => {
    const p = { branchId: BRANCH, month: "2026-12-01", courseId: null, enrolmentKind: "new", amountVnd: 1, firstPayment: true, monthRevenueVnd: 0 };
    expect(previewSchema.safeParse(p).success).toBe(true);
    expect(previewSchema.safeParse({ ...p, enrolmentKind: "any" }).success).toBe(false);
    expect(previewSchema.safeParse({ ...p, monthRevenueVnd: -1 }).success).toBe(false);
  });
});

describe("Vietnamese texts", () => {
  it("has a text for every outcome, kind and phase", () => {
    const t = vi.commissionRules;
    for (const o of ["applies", "overridden", "other_course", "other_enrolment_kind", "not_first_payment", "older_tier_set", "no_revenue", "below_threshold", "lower_tier"]) {
      expect((t.outcomes as Record<string, string>)[o], o).toBeTruthy();
    }
    for (const k of ["percent", "fixed_per_enrolment", "tier_bonus"]) {
      expect((t.kinds as Record<string, string>)[k], k).toBeTruthy();
      expect((t.kindHelp as Record<string, string>)[k], k).toBeTruthy();
    }
  });
});
