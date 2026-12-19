import { describe, expect, it } from "vitest";
import { settingDefaults } from "@/lib/settings/registry";
import { evaluateOwnerAlerts, monthPosition } from "./rules";
import { OWNER_ALERT_SETTING_KEYS, type OwnerAlertMeasures, type OwnerAlertSettings } from "./types";

const defaults = settingDefaults();
const SETTINGS = Object.fromEntries(OWNER_ALERT_SETTING_KEYS.map((k) => [k, defaults[k]])) as OwnerAlertSettings;
const B1 = "00000000-0000-4000-8000-0000000000b1";
const NOW = new Date("2026-12-19T00:00:00Z");
const AT = { today: "2026-12-19", now: NOW };

const empty = (branchId: string | null): OwnerAlertMeasures => ({
  branchId,
  salesMonthVnd: null, salesTargetVnd: null,
  renewalsRenewedLast: null, renewalsLostLast: null, renewalsOpenLast: null,
  renewalsRenewedBefore: null, renewalsLostBefore: null, renewalsOpenBefore: null,
  overdueVnd: null, overdueCount: null, classesUnderMinimum: null,
  leaversLast: null, leaversBefore: null, approvalsWaiting: null, approvalsOldestAt: null,
});
const branch = (over: Partial<OwnerAlertMeasures>): OwnerAlertMeasures => ({ ...empty(B1), ...over });
const center = (over: Partial<OwnerAlertMeasures>): OwnerAlertMeasures => ({ ...empty(null), ...over });
const holds = (m: OwnerAlertMeasures, kind: string, s: Partial<OwnerAlertSettings> = {}, at = AT) =>
  evaluateOwnerAlerts([m], { ...SETTINGS, ...s }, at).find((v) => v.kind === kind)!.holds;

describe("evaluateOwnerAlerts shape", () => {
  it("gives five verdicts per branch row and one for the center row", () => {
    const v = evaluateOwnerAlerts([branch({}), center({})], SETTINGS, AT);
    expect(v).toHaveLength(6);
    expect(v.filter((x) => x.branchId === B1).map((x) => x.kind).sort()).toEqual(
      ["behind_target", "class_under_minimum", "leavers_spike", "overdue_high", "renewals_drop"],
    );
    expect(v.filter((x) => x.branchId === null).map((x) => x.kind)).toEqual(["approvals_waiting"]);
  });
  it("an empty branch holds nothing (no target, no renewals, no figures)", () => {
    expect(evaluateOwnerAlerts([branch({}), center({})], SETTINGS, AT).some((v) => v.holds)).toBe(false);
  });
  it("monthPosition handles month ends and leap years", () => {
    expect(monthPosition("2028-02-10")).toEqual({ day: 10, dim: 29 });
    expect(monthPosition("2026-12-31")).toEqual({ day: 31, dim: 31 });
    expect(() => monthPosition("12/2026")).toThrow();
  });
});

describe("behind_target (10th, 80 %)", () => {
  // 19 December, 31 days: 80 % of 31,000,000 * 19/31 = 14,880,000 exactly.
  const target = 31_000_000;
  it("at the pace line it does not hold, one đồng below it holds", () => {
    expect(holds(branch({ salesTargetVnd: target, salesMonthVnd: 14_880_000 }), "behind_target")).toBe(false);
    expect(holds(branch({ salesTargetVnd: target, salesMonthVnd: 14_879_999 }), "behind_target")).toBe(true);
    expect(holds(branch({ salesTargetVnd: target, salesMonthVnd: 15_000_000 }), "behind_target")).toBe(false);
  });
  it("never holds without a target, with a zero target, or before the start day", () => {
    expect(holds(branch({ salesTargetVnd: null, salesMonthVnd: 0 }), "behind_target")).toBe(false);
    expect(holds(branch({ salesTargetVnd: 0, salesMonthVnd: 0 }), "behind_target")).toBe(false);
    expect(holds(branch({ salesTargetVnd: target, salesMonthVnd: 0 }), "behind_target", {}, { today: "2026-12-09", now: NOW })).toBe(false);
    expect(holds(branch({ salesTargetVnd: target, salesMonthVnd: 0 }), "behind_target", {}, { today: "2026-12-10", now: NOW })).toBe(true);
  });
  it("no sales at all counts as zero", () => {
    expect(holds(branch({ salesTargetVnd: target, salesMonthVnd: null }), "behind_target")).toBe(true);
  });
  it("is exact for large amounts (BigInt)", () => {
    const big = 9_000_000_000_000;
    expect(holds(branch({ salesTargetVnd: big, salesMonthVnd: 5_000_000_000_000 }), "behind_target")).toBe(false);
    expect(holds(branch({ salesTargetVnd: big, salesMonthVnd: 4_000_000_000_000 }), "behind_target")).toBe(true);
  });
});

describe("renewals_drop (10 points, at least 5 decided)", () => {
  // before: 8 of 10 renewed (80 %); last: 7 of 10 would be exactly 10 points lower.
  const m = (renewedLast: number, lostLast: number) =>
    branch({ renewalsRenewedLast: renewedLast, renewalsLostLast: lostLast, renewalsRenewedBefore: 8, renewalsLostBefore: 2 });
  it("exactly 10 points lower holds, 9 points lower does not", () => {
    expect(holds(m(7, 3), "renewals_drop")).toBe(true);
    expect(holds(m(8, 2), "renewals_drop")).toBe(false);
    expect(holds(branch({ renewalsRenewedLast: 71, renewalsLostLast: 29, renewalsRenewedBefore: 80, renewalsLostBefore: 20 }), "renewals_drop")).toBe(false);
    expect(holds(branch({ renewalsRenewedLast: 70, renewalsLostLast: 30, renewalsRenewedBefore: 80, renewalsLostBefore: 20 }), "renewals_drop")).toBe(true);
  });
  it("needs at least the minimum decided in both periods", () => {
    expect(holds(branch({ renewalsRenewedLast: 0, renewalsLostLast: 4, renewalsRenewedBefore: 40, renewalsLostBefore: 0 }), "renewals_drop")).toBe(false);
    expect(holds(branch({ renewalsRenewedLast: 0, renewalsLostLast: 5, renewalsRenewedBefore: 4, renewalsLostBefore: 0 }), "renewals_drop")).toBe(false);
    expect(holds(branch({ renewalsRenewedLast: 0, renewalsLostLast: 5, renewalsRenewedBefore: 5, renewalsLostBefore: 0 }), "renewals_drop")).toBe(true);
  });
  it("leaves open renewals out and ignores a rise", () => {
    expect(holds(branch({ renewalsRenewedLast: 5, renewalsLostLast: 0, renewalsOpenLast: 90, renewalsRenewedBefore: 5, renewalsLostBefore: 5 }), "renewals_drop")).toBe(false);
  });
  it("zero divisors never hold", () => {
    expect(holds(branch({ renewalsRenewedLast: 0, renewalsLostLast: 0, renewalsRenewedBefore: 0, renewalsLostBefore: 0 }), "renewals_drop", { "alerts.renewals_drop.min_decided": 1 } as never)).toBe(false);
  });
});

describe("overdue_high (20,000,000)", () => {
  it("at the amount it does not hold, one above it holds", () => {
    expect(holds(branch({ overdueVnd: 20_000_000 }), "overdue_high")).toBe(false);
    expect(holds(branch({ overdueVnd: 20_000_001 }), "overdue_high")).toBe(true);
    expect(holds(branch({ overdueVnd: 19_999_999 }), "overdue_high")).toBe(false);
    expect(holds(branch({ overdueVnd: null }), "overdue_high")).toBe(false);
  });
});

describe("class_under_minimum", () => {
  it("holds for one or more classes", () => {
    expect(holds(branch({ classesUnderMinimum: 0 }), "class_under_minimum")).toBe(false);
    expect(holds(branch({ classesUnderMinimum: 1 }), "class_under_minimum")).toBe(true);
    expect(holds(branch({ classesUnderMinimum: null }), "class_under_minimum")).toBe(false);
  });
});

describe("leavers_spike (50 %, at least 5)", () => {
  // before = 6 over three months, average 2: 50 % above is 3.
  it("at the rise it holds only when the minimum is met", () => {
    expect(holds(branch({ leaversLast: 5, leaversBefore: 10 }), "leavers_spike")).toBe(true); // 3.33 avg; 5 >= 5
    expect(holds(branch({ leaversLast: 5, leaversBefore: 10 }), "leavers_spike")).toBe(true);
    expect(holds(branch({ leaversLast: 4, leaversBefore: 0 }), "leavers_spike")).toBe(false); // below the minimum
    expect(holds(branch({ leaversLast: 5, leaversBefore: 0 }), "leavers_spike")).toBe(true); // no history, enough leavers
  });
  it("exactly 50 % above the average holds, just below does not", () => {
    // average of before = 6 (18 over three months); 50 % above = 9.
    expect(holds(branch({ leaversLast: 9, leaversBefore: 18 }), "leavers_spike")).toBe(true);
    expect(holds(branch({ leaversLast: 8, leaversBefore: 18 }), "leavers_spike")).toBe(false);
    expect(holds(branch({ leaversLast: 10, leaversBefore: 18 }), "leavers_spike")).toBe(true);
  });
  it("null measures are zero", () => {
    expect(holds(branch({ leaversLast: null, leaversBefore: null }), "leavers_spike")).toBe(false);
  });
});

describe("approvals_waiting (48 hours, center row)", () => {
  const oldest = (hoursAgo: number, extraMs = 0) => center({ approvalsWaiting: 1, approvalsOldestAt: new Date(NOW.getTime() - hoursAgo * 3_600_000 - extraMs).toISOString() });
  it("exactly at the wait it holds, a millisecond less does not", () => {
    expect(holds(oldest(48), "approvals_waiting")).toBe(true);
    expect(holds(oldest(48, -1), "approvals_waiting")).toBe(false);
    expect(holds(oldest(47), "approvals_waiting")).toBe(false);
    expect(holds(oldest(100), "approvals_waiting")).toBe(true);
  });
  it("nothing waiting, or an unreadable time, does not hold", () => {
    expect(holds(center({}), "approvals_waiting")).toBe(false);
    expect(holds(center({ approvalsOldestAt: "not a date" }), "approvals_waiting")).toBe(false);
  });
});

describe("settings off", () => {
  it("a switched-off alert never holds and is reported as not enabled", () => {
    const m = branch({ overdueVnd: 99_000_000, classesUnderMinimum: 3 });
    const v = evaluateOwnerAlerts([m], { ...SETTINGS, "alerts.overdue_high.enabled": false }, AT);
    const overdue = v.find((x) => x.kind === "overdue_high")!;
    expect(overdue).toMatchObject({ enabled: false, holds: false });
    expect(v.find((x) => x.kind === "class_under_minimum")).toMatchObject({ enabled: true, holds: true });
  });
  it("approvals off", () => {
    const v = evaluateOwnerAlerts([center({ approvalsWaiting: 2, approvalsOldestAt: "2020-01-01T00:00:00Z" })], { ...SETTINGS, "alerts.approvals_waiting.enabled": false }, AT);
    expect(v).toEqual([{ kind: "approvals_waiting", branchId: null, enabled: false, holds: false }]);
  });
  it("custom thresholds are honoured", () => {
    expect(holds(branch({ overdueVnd: 5_000_001 }), "overdue_high", { "alerts.overdue_high.amount_vnd": 5_000_000 })).toBe(true);
  });
});
