import { describe, expect, it } from "vitest";
import { commissionCell, emptyCommissionCell, emptyPayCell, payCell } from "./pay-commission-model";
import { COMMISSION_SERIES, PAY_SERIES, parseHiddenSeries, toggleHidden, TREND_SERIES, visibleOf } from "./series";

describe("registry", () => {
  it("pay: approved and draft; commission: approved, draft and not-yet-filed", () => {
    expect(PAY_SERIES.map((s) => s.key)).toEqual(["pay-approved", "pay-draft"]);
    expect(COMMISSION_SERIES.map((s) => s.key)).toEqual(["commission-approved", "commission-draft", "commission-unfiled"]);
  });
  it("fills are solid; only provisional series use the light pattern, so colour is not the only signal", () => {
    for (const s of [...PAY_SERIES, ...COMMISSION_SERIES]) expect(s.pattern).toBe(s.provisional ? "light" : "solid");
  });
  it("the trend lines are the two approved measures, solid, told apart by line style and marker", () => {
    expect(TREND_SERIES.map((s) => s.key)).toEqual(["pay-approved", "commission-approved"]);
    expect(TREND_SERIES.every((s) => s.pattern === "solid")).toBe(true);
    expect(new Set(TREND_SERIES.map((s) => s.line)).size).toBe(2);
    expect(new Set(TREND_SERIES.map((s) => s.marker)).size).toBe(2);
  });
  it("reads each value from its own field, never adding one series into another", () => {
    const p = payCell({ ...emptyPayCell(), approvedVnd: 7, draftVnd: 3 });
    expect(PAY_SERIES.map((s) => s.value(p))).toEqual([7, 3]);
    const c = commissionCell({ ...emptyCommissionCell(), approvedVnd: 10, draftVnd: 4, unfiledVnd: 6 });
    expect(COMMISSION_SERIES.map((s) => s.value(c))).toEqual([10, 4, 6]);
  });
});

describe("hide", () => {
  it("drops unknown values and takes a string or an array", () => {
    expect(parseHiddenSeries("pay-draft,bogus", ["pay", "commission"])).toEqual(["pay-draft"]);
    expect(parseHiddenSeries(["commission-draft", "commission-unfiled"], ["pay", "commission"])).toEqual(["commission-draft", "commission-unfiled"]);
    expect(parseHiddenSeries(undefined, ["pay"])).toEqual([]);
  });
  it("commission keys are unknown to a caller without commission", () => {
    expect(parseHiddenSeries("commission-draft,pay-draft", ["pay"])).toEqual(["pay-draft"]);
  });
  it("a section never loses its last series", () => {
    expect(parseHiddenSeries("pay-approved,pay-draft,commission-draft", ["pay", "commission"])).toEqual(["commission-draft"]);
  });
  it("toggles in the legend; the last visible one cannot be hidden", () => {
    expect(toggleHidden([], "pay-draft", "pay")).toEqual(["pay-draft"]);
    expect(toggleHidden(["pay-draft"], "pay-approved", "pay")).toBeNull();
    expect(toggleHidden(["pay-draft"], "pay-draft", "pay")).toEqual([]);
    expect(toggleHidden(["pay-draft"], "commission-draft", "commission")).toEqual(["pay-draft", "commission-draft"]);
  });
  it("keeps visible series in registry order", () => {
    expect(visibleOf(COMMISSION_SERIES, ["commission-draft"]).map((s) => s.key)).toEqual(["commission-approved", "commission-unfiled"]);
  });
});
