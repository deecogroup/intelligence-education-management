import { describe, expect, it } from "vitest";
import { COMPARE_FIGURES, DEFAULT_FIGURE, figureByKey, figuresOn, visibleFigures, type BranchFigures } from "./compare-figures";
import { figuresFor } from "./compare-group-figures";
import { parseCompareParams } from "./compare-params";
import { zeroMoney } from "./money-model";
import { zeroFigures } from "./students-model";
import { zeroTeaching } from "./teaching-model";

const B = "b0000000-0000-4000-8000-00000000000b";
const portalList = () => figureByKey("portalSignIns")!.drill("2026-11", B, 3);
const empty = (): BranchFigures => ({ money: zeroMoney(), students: zeroFigures(), teaching: zeroTeaching(), overdueVnd: 0, zalo: null });

describe("COMPARE_FIGURES", () => {
  it("has unique keys, a direction and a label for every figure, and the default exists", () => {
    const keys = COMPARE_FIGURES.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const f of COMPARE_FIGURES) {
      expect(["higher", "lower"]).toContain(f.better);
      expect(f.labelKey).toBeTruthy();
      expect(f.resource).toBe("finance_reports");
    }
    expect(figureByKey(DEFAULT_FIGURE)).toBeDefined();
  });

  it("marks leavers, refunds, discounts, overdue and outstanding as lower-is-better (defaults row 384)", () => {
    const lower = COMPARE_FIGURES.filter((f) => f.better === "lower").map((f) => f.key).sort();
    expect(lower).toEqual(["cancelled", "discountVnd", "left", "makeupExpired", "makeupOutstanding", "outstandingVnd", "overdueVnd", "refundVnd", "substituted"]);
  });

  it("has no commission, pay or margin figure", () => {
    for (const f of COMPARE_FIGURES) expect(f.key.toLowerCase()).not.toMatch(/commission|pay|margin/);
  });

  it("reads each figure from the right place and gives null for a rate without a denominator", () => {
    const f = empty();
    f.money.earnedVnd = 5_000_000;
    f.overdueVnd = 700;
    f.students.active = 4;
    f.students.earnedVnd = 5_000_000;
    f.students.ended = 0;
    f.students.leads = 10;
    f.students.enrolledLeads = 3;
    const v = (k: string) => figureByKey(k)!.value(f);
    expect(v("earnedVnd")).toBe(5_000_000);
    expect(v("overdueVnd")).toBe(700);
    expect(v("active")).toBe(4);
    expect(v("renewalRate")).toBeNull();
    expect(v("conversion")).toBe(30);
    expect(v("salesProgress")).toBeNull();
    expect(v("revenuePerActive")).toBe(1_250_000);
  });

  it("drill-downs are null for zero or missing values and open a list for a real one", () => {
    for (const f of COMPARE_FIGURES) expect(f.drill("2026-11", B, 0, empty())).toBeNull();
    const some = empty();
    some.students.enrolledLeads = 2;
    some.students.salesRevenueVnd = 10;
    expect(figureByKey("conversion")!.drill("2026-11", B, 20, some)).toContain("stage=enrolled");
    expect(figureByKey("salesProgress")!.drill("2026-11", B, 20, some)).toContain("/staff/commission/dashboard");
    expect(figureByKey("discountVnd")!.drill("2026-11", B, 100)).toBeNull();
    expect(figureByKey("earnedVnd")!.drill("2026-11", B, 100)).toContain("/staff/reports/earned-outstanding");
    expect(figureByKey("earnedVnd")!.drill("2026-11", B, 100)).toContain(B);
    expect(figureByKey("active")!.drill("2026-11", B, 3)).toContain("/staff/reports/students");
    expect(figureByKey("renewalRate")!.drill("2026-11", B, null)).toBeNull();
  });

  it("has the ten teaching and parents figures of #158 with their direction and unit (defaults row 399)", () => {
    const sections = (s: string) => COMPARE_FIGURES.filter((f) => f.section === s).map((f) => f.key);
    expect(sections("teaching")).toEqual(["fillRate", "roomUsage", "attendanceRate", "cancelled", "substituted", "sameDayReports", "makeupOutstanding", "makeupExpired"]);
    expect(sections("parents")).toEqual(["portalSignIns", "consentRate", "zaloLinked"]);
    expect(COMPARE_FIGURES.filter((f) => f.section === "teaching" || f.section === "parents").every((f) => f.unit === "count" || f.unit === "percent")).toBe(true);
    expect(figureByKey("roomUsage")!.better).toBe("higher");
  });

  it("reads teaching figures through the rate helpers (null without a denominator, room usage can pass 100)", () => {
    const f = empty();
    expect(figureByKey("fillRate")!.value(f)).toBeNull();
    f.teaching.placeSum = 1;
    f.teaching.capacitySum = 3;
    f.teaching.roomMinutesUsed = 1200;
    f.teaching.roomMinutesOpen = 1000;
    f.teaching.portalAccounts = 6;
    f.teaching.reportDays = 4;
    f.teaching.reportSameDay = 3;
    expect(figureByKey("fillRate")!.value(f)).toBe(33.3);
    expect(figureByKey("roomUsage")!.value(f)).toBe(120);
    expect(figureByKey("sameDayReports")!.value(f)).toBe(75);
    expect(figureByKey("portalSignIns")!.value(f)).toBe(6);
  });

  it("opens the matching list for a real value, nothing for 0 and for portal sign-ins", () => {
    expect(figureByKey("cancelled")!.drill("2026-11", B, 2)).toBe(`/staff/overview/teaching/list?kind=cancelled&month=2026-11&branch=${B}`);
    expect(figureByKey("sameDayReports")!.drill("2026-11", B, 50)).toContain("report=late");
    expect(figureByKey("makeupExpired")!.drill("2026-11", B, 1)).toContain("status=expired");
    expect(figureByKey("roomUsage")!.drill("2026-11", B, 10)).toContain("kind=rooms");
    expect(figureByKey("consentRate")!.drill("2026-11", B, 60)).toContain("/staff/reports/students/list?kind=active&month=2026-11&consent=missing");
    expect(figureByKey("portalSignIns")!.drill("2026-11", B, 5)).toBe(`/staff/overview/teaching/list?kind=signins&month=2026-11&branch=${B}`);
    expect(figureByKey("fillRate")!.drill("2026-11", B, null)).toBeNull();
  });

  it("visibleFigures filters by resource", () => {
    expect(visibleFigures(() => true, { zaloLinking: true })).toHaveLength(COMPARE_FIGURES.length);
    expect(visibleFigures(() => false, { zaloLinking: true })).toHaveLength(0);
  });
});

describe("families linked to Zalo in the comparison (#514)", () => {
  it("does not exist while FEATURE_ZALO_LINKING is off, and is a parents percentage without a list when on", () => {
    expect(figuresOn({ zaloLinking: false }).map((f) => f.key)).not.toContain("zaloLinked");
    expect(visibleFigures(() => true, { zaloLinking: false })).toHaveLength(COMPARE_FIGURES.length - 1);
    expect(figuresOn({ zaloLinking: true })).toContain(figureByKey("zaloLinked"));
    const f = figureByKey("zaloLinked")!;
    expect(f).toMatchObject({ section: "parents", unit: "percent", better: "higher", resource: "finance_reports" });
    expect(f.value({ ...empty(), zalo: { active: 520, zaloLinked: 412 } })).toBe(79.2);
    expect(f.value({ ...empty(), zalo: { active: 0, zaloLinked: 0 } })).toBeNull();
    expect(f.value(empty())).toBeNull();
    expect(f.drill("2026-11", B, 79.2)).toBeNull();
  });

  it("is a view option, sort and figure of the URL only while the flag is on", () => {
    const raw = { figure: "zaloLinked", sort: "zaloLinked" };
    expect(parseCompareParams(raw, "2026-12", "branch", { zaloLinking: true })).toMatchObject({ figure: "zaloLinked", sort: "zaloLinked", dir: "desc", sorted: true });
    for (const off of [parseCompareParams(raw, "2026-12", "branch", { zaloLinking: false }), parseCompareParams(raw, "2026-12")]) expect(off).toMatchObject({ figure: DEFAULT_FIGURE, sort: DEFAULT_FIGURE, sorted: false });
    expect(figuresFor("course", { zaloLinking: true }).map((x) => x.key)).not.toContain("zaloLinked");
    expect(portalList()).toContain("kind=signins&month=2026-11");
  });
});
