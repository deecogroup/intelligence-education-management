import { describe, expect, it } from "vitest";
import {
  SETTING_KEYS,
  TENANT_SETTINGS,
  settingDefault,
  sameSettingValue,
  parseSettingValue,
} from "@/lib/settings/registry";
import type { CenterRule } from "@/lib/settings/service";
import {
  draftOf,
  formatIntegerValue,
  formatValue,
  minuteChoices,
  minuteToTime,
  splitTime,
  wireOf,
} from "./draft";

const rule = (
  key: (typeof SETTING_KEYS)[number],
  value?: unknown,
): CenterRule =>
  ({
    key,
    group: TENANT_SETTINGS[key].group,
    definition: TENANT_SETTINGS[key],
    value: value === undefined ? settingDefault(key) : value,
    defaultValue: settingDefault(key),
    isDefault: true,
    version: null,
    updatedAt: null,
    storedInvalid: false,
    inUse: true,
  }) as CenterRule;

describe("center rules drafts", () => {
  it("an untouched draft equals the stored value for every setting, and parses", () => {
    for (const key of SETTING_KEYS) {
      const r = rule(key);
      const wire = wireOf(r, draftOf(r));
      expect(sameSettingValue(wire, r.value), key).toBe(true);
      expect(parseSettingValue(key, wire).ok, key).toBe(true);
    }
  });

  it("converts times, numbers and no-limit", () => {
    expect(minuteToTime(1260)).toBe("21:00");
    expect(wireOf(rule("messaging.quiet_hours_end_minute"), "06:30")).toBe(390);
    expect(wireOf(rule("messaging.quiet_hours_end_minute"), "")).toBe("");
    expect(wireOf(rule("payments.overdue_grace_days"), "-2")).toBe(-2);
    expect(wireOf(rule("payments.overdue_grace_days"), "1.5")).toBe(1.5);
    expect(wireOf(rule("payments.overdue_grace_days"), "")).toBe("");
    expect(wireOf(rule("makeup.credit_valid_days"), null)).toBeNull();
  });

  it("a blank-is-unset number is null only when empty; unreadable text is kept so it is refused", () => {
    const r = rule("promotions.early_renewal_sessions_left");
    expect(wireOf(r, "")).toBeNull();
    expect(wireOf(r, "  ")).toBeNull();
    expect(wireOf(r, "3")).toBe(3);
    for (const text of ["3-5", "3-", "3e", "abc"]) {
      const wire = wireOf(r, text);
      expect(wire, text).toBe(text);
      expect(parseSettingValue(r.key, wire).ok, text).toBe(false);
    }
  });

  it("lessons left (#638): empty means not set, a number is kept, bad values go to the server", () => {
    const key = "promotions.early_renewal_sessions_left";
    expect(draftOf(rule(key))).toBe("");
    expect(draftOf(rule(key, 3))).toBe("3");
    expect(wireOf(rule(key), "")).toBeNull();
    expect(wireOf(rule(key), "  ")).toBeNull();
    expect(wireOf(rule(key), "3")).toBe(3);
    expect(wireOf(rule(key), "60")).toBe(60);
    expect(parseSettingValue(key, 60).ok).toBe(false);
    expect(parseSettingValue(key, 0).ok).toBe(false);
    expect(parseSettingValue(key, 2.5).ok).toBe(false);
    expect(parseSettingValue(key, 1).ok).toBe(true);
    expect(parseSettingValue(key, 50).ok).toBe(true);
    expect(parseSettingValue(key, null).ok).toBe(true);
    // Other nullable integers keep the checkbox form: an empty text is not "no limit".
    expect(wireOf(rule("makeup.credit_valid_days"), "")).toBe("");
  });

  it("puts lists in stored order", () => {
    expect(
      wireOf(rule("messaging.payment_reminder_days_before"), [3, 14, 7]),
    ).toEqual([14, 7, 3]);
    expect(wireOf(rule("payments.record_roles"), ["sales", "owner"])).toEqual([
      "owner",
      "sales",
    ]);
  });

  it("splits a time for the selects and offers 5-minute steps unless the stored value is off the grid", () => {
    expect(splitTime("21:05", 0)).toEqual({ hour: "21", minute: "05" });
    expect(splitTime("", 1260)).toEqual({ hour: "21", minute: "00" });
    expect(minuteChoices(1260)).toHaveLength(12);
    expect(minuteChoices(1260)[11]).toBe("55");
    expect(minuteChoices(1263)).toHaveLength(60);
    expect(minuteChoices(1263)[59]).toBe("59");
  });
});

describe("amounts of integer settings (unit vnd)", () => {
  it("shows thousand separators, and plain numbers for other units", () => {
    expect(formatIntegerValue({ unit: "vnd" }, 200000)).toBe("200.000");
    expect(formatIntegerValue({ unit: "vnd" }, 100000000)).toBe("100.000.000");
    expect(formatIntegerValue({ unit: "days" }, 1800)).toBe("1800");
  });

  it("writes the default of the referral discount as 200.000 with the unit", () => {
    const labels = { t: (k: string) => (k === "units.vnd" ? "₫" : k), roleLabel: String, optionLabel: String };
    expect(formatValue(TENANT_SETTINGS["referrals.reward_discount_vnd"], 200000, labels)).toBe("200.000 ₫");
  });
});
