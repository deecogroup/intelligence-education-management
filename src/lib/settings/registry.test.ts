import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  checkSettingRules,
  normalizePolicyText,
  parseSettingValue,
  POLICY_TEXT_MAX_LENGTH,
  POLICY_TEXT_MAX_LINES,
  receiptFormatValid,
  SETTING_GROUPS,
  SETTING_KEYS,
  settingDefaults,
  SUPPORT_SETTING_GROUP,
  TENANT_SETTINGS,
  type SettingDefinition,
  type SettingValue,
  type SettingValues,
} from "./registry";

// Issue #78 AC1, AC3, AC4 (ADR 0013). The database side of the agreement is
// tests/db/tenant-settings.test.ts.

const root = path.resolve(__dirname, "../../..");
const defs = Object.entries(TENANT_SETTINGS) as [
  keyof typeof TENANT_SETTINGS,
  SettingDefinition,
][];

describe("registry shape", () => {
  it("keys follow tenant_setting_key_check and groups are known", () => {
    for (const [key, def] of defs) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/);
      expect([...SETTING_GROUPS, SUPPORT_SETTING_GROUP]).toContain(def.group);
      expect(def.scope).toBe("center");
    }
  });

  it("every default is a valid value, in its stored form, and the defaults satisfy the rules", () => {
    for (const [key, def] of defs) {
      expect(parseSettingValue(key, def.default), key).toEqual({
        ok: true,
        value: def.default,
      });
    }
    expect(checkSettingRules(settingDefaults())).toEqual({});
  });

  it("ranges are sane", () => {
    for (const [key, def] of defs) {
      if (def.kind === "integer" || def.kind === "integer_list") {
        expect(
          Number.isSafeInteger(def.min) &&
            Number.isSafeInteger(def.max) &&
            def.min <= def.max,
          key,
        ).toBe(true);
      }
      if (def.kind === "vnd")
        for (const v of def.options)
          expect(Number.isSafeInteger(v) && v > 0, key).toBe(true);
    }
  });

  it("each defaults row exists in defaults.md and is marked as a tenant setting", () => {
    const md = readFileSync(
      path.join(root, "docs/decisions/defaults.md"),
      "utf8",
    );
    const rows = new Map<number, string[]>();
    for (const line of md.split("\n")) {
      const m = /^\| (\d+) \|/.exec(line);
      if (m) rows.set(Number(m[1]), line.split(" | "));
    }
    for (const [key, def] of defs) {
      const row = rows.get(def.defaultsRow);
      expect(row, `${key}: row ${def.defaultsRow}`).toBeDefined();
      expect(
        row![3],
        `${key}: row ${def.defaultsRow} "Tenant setting?"`,
      ).toMatch(/^Yes/);
    }
  });

  it("covers the defaults rows of issue #78", () => {
    const rows = new Set(defs.map(([, d]) => d.defaultsRow));
    for (const r of [2, 3, 4, 5, 12, 13, 22, 24, 31, 33])
      expect(rows.has(r), `row ${r}`).toBe(true);
  });

  it("types values by kind", () => {
    expectTypeOf<
      SettingValue<"payments.max_instalments">
    >().toEqualTypeOf<number>();
    expectTypeOf<SettingValue<"makeup.credit_valid_days">>().toEqualTypeOf<
      number | null
    >();
    expectTypeOf<
      SettingValue<"portal.students_see_payments">
    >().toEqualTypeOf<boolean>();
    expectTypeOf<SettingValue<"money.rounding_mode">>().toEqualTypeOf<
      "nearest" | "up" | "down"
    >();
    expectTypeOf<SettingValue<"payments.void_roles">>().toEqualTypeOf<
      readonly ("owner" | "branch_manager" | "accountant" | "sales")[]
    >();
    expectTypeOf<
      SettingValue<"students.code_prefix">
    >().toEqualTypeOf<string>();
  });
});

describe("parseSettingValue (AC3, AC4)", () => {
  it("integers: whole numbers in range; null only when nullable", () => {
    expect(parseSettingValue("payments.overdue_grace_days", -1)).toEqual({
      ok: false,
      code: "settings.out_of_range",
    });
    expect(parseSettingValue("payments.overdue_grace_days", 61)).toEqual({
      ok: false,
      code: "settings.out_of_range",
    });
    expect(parseSettingValue("payments.overdue_grace_days", 1.5)).toEqual({
      ok: false,
      code: "settings.invalid_value",
    });
    expect(parseSettingValue("payments.overdue_grace_days", "3")).toEqual({
      ok: false,
      code: "settings.invalid_value",
    });
    expect(parseSettingValue("payments.overdue_grace_days", null)).toEqual({
      ok: false,
      code: "settings.invalid_value",
    });
    expect(parseSettingValue("makeup.credit_valid_days", null)).toEqual({
      ok: true,
      value: null,
    });
    expect(parseSettingValue("payments.overdue_grace_days", 0)).toEqual({
      ok: true,
      value: 0,
    });
  });

  it("minutes of the day and VND options", () => {
    expect(
      parseSettingValue("messaging.quiet_hours_start_minute", 1440).ok,
    ).toBe(false);
    expect(parseSettingValue("messaging.quiet_hours_start_minute", 0)).toEqual({
      ok: true,
      value: 0,
    });
    expect(parseSettingValue("money.rounding_unit_vnd", 1000)).toEqual({
      ok: true,
      value: 1000,
    });
    expect(parseSettingValue("money.rounding_unit_vnd", 250)).toEqual({
      ok: false,
      code: "settings.out_of_range",
    });
    expect(parseSettingValue("money.rounding_unit_vnd", 0.5)).toEqual({
      ok: false,
      code: "settings.invalid_value",
    });
  });

  it("booleans and enums", () => {
    expect(parseSettingValue("portal.students_see_payments", false)).toEqual({
      ok: true,
      value: false,
    });
    expect(parseSettingValue("portal.students_see_payments", "false").ok).toBe(
      false,
    );
    expect(
      parseSettingValue("payments.receipt_number_reset", "monthly").ok,
    ).toBe(false);
  });

  it("role lists: known options only, each once, stored in option order", () => {
    expect(
      parseSettingValue("payments.record_roles", ["sales", "owner"]),
    ).toEqual({ ok: true, value: ["owner", "sales"] });
    expect(parseSettingValue("payments.record_roles", [])).toEqual({
      ok: true,
      value: [],
    });
    expect(
      parseSettingValue("payments.record_roles", ["owner", "teacher"]),
    ).toEqual({ ok: false, code: "settings.list_invalid" });
    expect(
      parseSettingValue("payments.record_roles", ["owner", "owner"]),
    ).toEqual({ ok: false, code: "settings.list_invalid" });
    expect(parseSettingValue("classes.max_override_roles", ["sales"])).toEqual({
      ok: false,
      code: "settings.list_invalid",
    });
    expect(parseSettingValue("payments.record_roles", "owner")).toEqual({
      ok: false,
      code: "settings.invalid_value",
    });
  });

  it("day lists: distinct, in range, at most 5, stored in descending order", () => {
    expect(
      parseSettingValue("messaging.payment_reminder_days_before", [3, 14, 7]),
    ).toEqual({ ok: true, value: [14, 7, 3] });
    expect(
      parseSettingValue("messaging.payment_reminder_days_before", [3, 3]).ok,
    ).toBe(false);
    expect(
      parseSettingValue("messaging.payment_reminder_days_before", [0]),
    ).toEqual({ ok: false, code: "settings.out_of_range" });
    expect(
      parseSettingValue(
        "messaging.payment_reminder_days_before",
        [1, 2, 3, 4, 5, 6],
      ),
    ).toEqual({ ok: false, code: "settings.list_invalid" });
  });

  it("student code prefix as app_next_student_codes", () => {
    for (const ok of ["HV", "A", "hv-2026", "X.Y_Z", "ABCDEFGHIJ"])
      expect(parseSettingValue("students.code_prefix", ok).ok, ok).toBe(true);
    for (const bad of ["", "-HV", "HV 1", "ABCDEFGHIJK", "Học"]) {
      expect(parseSettingValue("students.code_prefix", bad), bad).toEqual({
        ok: false,
        code: "settings.code_prefix_invalid",
      });
    }
  });

  it("receipt number formats as app_receipt_number (0032 §7)", () => {
    for (const ok of [
      "{branch}-{yyyy}-{seq:5}",
      "PT/{branch}/{seq}",
      "{branch}-{seq:3}",
      "PT{yy}/{branch}/{seq:1}",
      "PT {branch}-{yy}-{seq}",
    ]) {
      expect(receiptFormatValid(ok), ok).toBe(true);
    }
    for (const bad of [
      "",
      "{branch}{yy}{seq}", // branch followed by a token
      "X{branch}-{seq}", // branch after a letter
      "{branch}-{seq}-{seq}",
      "{seq}",
      "{branch}-{seq}-{month}",
      "{branch}-{seq:0}",
      "{branch}-{seq}\t",
      "Số {branch}-{yy}-{seq}", // literals are printable ASCII only
      "\u0e31{branch}-{seq}", // Thai mark before {branch}
      "{branch}\u0e31-{seq}",
      "\u0903{branch}-{seq}", // Devanagari spacing mark
      "{branch}\u0903-{seq}",
      "{branch}-{seq}\u00e9",
      `{branch}-${"x".repeat(30)}-{seq}`,
    ]) {
      expect(receiptFormatValid(bad), bad).toBe(false);
    }
  });
});

describe("registration form policy text (issue #88 AC3)", () => {
  const KEY = "registration_form.policy_text" as const;
  const parse = (v: unknown) => parseSettingValue(KEY, v);

  it("is a string setting whose default is empty (the placeholder prints)", () => {
    expectTypeOf<SettingValue<typeof KEY>>().toEqualTypeOf<string>();
    expect(TENANT_SETTINGS[KEY].default).toBe("");
    expect(parse("")).toEqual({ ok: true, value: "" });
  });

  it("keeps Vietnamese text, line breaks, list lines and indentation", () => {
    const text =
      "Điều 1. Học phí đã đóng không hoàn lại.\n\n- Bảo lưu tối đa 1 lần.\n  - Báo trước 7 ngày.\tXin cảm ơn.";
    expect(parse(text)).toEqual({ ok: true, value: text });
  });

  it("stores a normalised form: LF line ends, NFC, no trailing spaces or edge blank lines", () => {
    const decomposed = "Hoc phi\u0301"; // "í" typed as i + combining acute
    expect(normalizePolicyText(decomposed)).toBe("Hoc phí");
    expect(parse("\r\n\r\nDòng 1  \r\nDòng 2\t\rDòng 3\n\n \n")).toEqual({
      ok: true,
      value: "Dòng 1\nDòng 2\nDòng 3",
    });
    // Blank only = the default: the row is removed and the placeholder prints again.
    expect(parse(" \n\t\r\n ")).toEqual({ ok: true, value: "" });
  });

  it("refuses control characters and text that is too long", () => {
    for (const bad of ["a\u0000b", "a\u0007b", "a\u001bb", "a\u0085b", "a\u2028b", "a\u2029b", "a\u007fb"])
      expect(parse(bad), JSON.stringify(bad)).toEqual({ ok: false, code: "settings.text_invalid" });
    expect(parse("ư".repeat(POLICY_TEXT_MAX_LENGTH))).toMatchObject({ ok: true });
    expect(parse("ư".repeat(POLICY_TEXT_MAX_LENGTH + 1))).toEqual({ ok: false, code: "settings.text_too_long" });
    // Counted after normalisation: trailing spaces do not count.
    expect(parse(`${"a".repeat(POLICY_TEXT_MAX_LENGTH)}   `)).toMatchObject({ ok: true });
    expect(parse(Array(POLICY_TEXT_MAX_LINES).fill("x").join("\n"))).toMatchObject({ ok: true });
    expect(parse(Array(POLICY_TEXT_MAX_LINES + 1).fill("x").join("\n"))).toEqual({
      ok: false,
      code: "settings.text_too_long",
    });
    expect(parse(42)).toEqual({ ok: false, code: "settings.invalid_value" });
  });
});

describe("cross-setting rules (AC4)", () => {
  const values = (over: Partial<Record<keyof SettingValues, unknown>>) =>
    ({ ...settingDefaults(), ...over }) as SettingValues;

  it("quiet hours: start and end differ", () => {
    expect(
      checkSettingRules(values({ "messaging.quiet_hours_end_minute": 1260 })),
    ).toEqual({
      "messaging.quiet_hours_end_minute": "settings.quiet_hours_equal",
    });
  });

  it("overdue: escalation not before the grace period ends", () => {
    expect(
      checkSettingRules(values({ "payments.overdue_grace_days": 8 })),
    ).toEqual({
      "payments.overdue_escalate_days": "settings.escalate_before_grace",
    });
    expect(
      checkSettingRules(values({ "payments.overdue_grace_days": 7 })),
    ).toEqual({});
  });

  it("receipt numbers: a year token exactly when the counter restarts yearly", () => {
    expect(
      checkSettingRules(values({ "payments.receipt_number_reset": "never" })),
    ).toEqual({
      "payments.receipt_number_format": "settings.receipt_format_year",
    });
    expect(
      checkSettingRules(
        values({
          "payments.receipt_number_reset": "never",
          "payments.receipt_number_format": "{branch}-{seq:6}",
        }),
      ),
    ).toEqual({});
    expect(
      checkSettingRules(
        values({ "payments.receipt_number_format": "{branch}-{seq:6}" }),
      ),
    ).toEqual({
      "payments.receipt_number_format": "settings.receipt_format_year",
    });
  });
});

describe("single read path (AC1)", () => {
  // Only src/db (the table) and src/lib/settings read or write tenant_setting; everything else
  // calls getTenantSettings() / saveCenterRules().
  const allowed = [
    path.join("src", "db") + path.sep,
    path.join("src", "lib", "settings") + path.sep,
  ];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(ts|tsx|mts)$/.test(name) && !/\.test\.tsx?$/.test(name))
        files.push(full);
    }
  };
  walk(path.join(root, "src"));

  it("no other source file touches the tenant_setting table", () => {
    const offenders = files
      .map((f) => path.relative(root, f))
      .filter((f) => !allowed.some((a) => f.startsWith(a)))
      .filter((f) =>
        /\btenantSetting\b|\b(from|into|update|join)\s+(public\.)?tenant_setting\b/i.test(
          readFileSync(path.join(root, f), "utf8"),
        ),
      );
    expect(offenders).toEqual([]);
  });

  it("every setting key the code names is registered", () => {
    // String literals that look like a key of an existing setting area and are passed to the
    // settings API (getTenantSetting(s) calls) must be registered; the type checker enforces it
    // too, this guards casts.
    const unknown: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const call of src.matchAll(
        /getTenantSettings?\(\s*\w+\s*,\s*(\[[^\]]*\]|"[^"]+")/g,
      )) {
        for (const k of call[1].matchAll(/"([^"]+)"/g))
          if (!(SETTING_KEYS as readonly string[]).includes(k[1]))
            unknown.push(k[1]);
      }
    }
    expect(unknown).toEqual([]);
  });
});
