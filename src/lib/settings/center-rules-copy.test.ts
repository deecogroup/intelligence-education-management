import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { isSupportSetting, SETTING_GROUPS, SETTING_KEYS, TENANT_SETTINGS } from "./registry";

// Issue #78 / ADR 0013: every registered setting has its Vietnamese label and help text (and one
// label per option of an enum) under `centerRules`; every group has a title.
function at(path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      vi.centerRules,
    );
}

describe("center rules copy", () => {
  it("has a title for every group", () => {
    for (const group of SETTING_GROUPS)
      expect(at(`groups.${group}`), group).toEqual(expect.any(String));
  });

  // Support-only settings (#575, ADR 0021) are on no screen, so they have no text.
  it.each(SETTING_KEYS.filter((k) => !isSupportSetting(k)))("%s has label and help", (key) => {
    expect(at(`${key}.label`)).toEqual(expect.stringMatching(/\S/));
    expect(at(`${key}.help`)).toEqual(expect.stringMatching(/\S/));
  });

  it.each(
    SETTING_KEYS.filter((k) => {
      const def = TENANT_SETTINGS[k];
      return def.kind === "integer" && "blankIsUnset" in def && def.blankIsUnset === true;
    }),
  )("%s (blank is unset) has placeholder and error texts", (key) => {
    expect(at(`${key}.placeholder`)).toEqual(expect.stringMatching(/\S/));
    expect(at(`${key}.error`)).toEqual(expect.stringMatching(/\S/));
  });

  it.each(SETTING_KEYS)("%s has option labels where it has options", (key) => {
    const def = TENANT_SETTINGS[key];
    if (def.kind !== "enum") return;
    for (const option of def.options)
      expect(at(`${key}.options.${option}`), `${key}.${option}`).toEqual(
        expect.stringMatching(/\S/),
      );
  });

  it("has every error text the registry can return", () => {
    for (const code of [
      "unknown_setting",
      "invalid_value",
      "out_of_range",
      "list_invalid",
      "code_prefix_invalid",
      "receipt_format_invalid",
      "receipt_format_year",
      "quiet_hours_equal",
      "escalate_before_grace",
    ]) {
      expect(
        (vi.errors.settings as Record<string, string>)[code],
        code,
      ).toBeTruthy();
    }
  });

  it("shows the receipt number tokens as literal braces, without stray quotes", () => {
    const t = createTranslator({ locale: "vi", messages: vi as never }) as unknown as (key: string) => string;
    const help = t("centerRules.payments.receipt_number_format.help");
    expect(help).toContain("{branch}-{yyyy}-{seq:5}");
    expect(help).not.toContain("'");
    const error = t("errors.settings.receipt_format_invalid");
    expect(error).toContain("{branch}");
    expect(error).not.toContain("'");
  });
});
