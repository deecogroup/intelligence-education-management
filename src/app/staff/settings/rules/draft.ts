// Form drafts for the Center rules screen (issue #78): the value of one setting as the input holds
// it (text for numbers and times, arrays for lists) and the conversion back to the stored form.
import { formatVnd } from "@/lib/format/money";
import type { SettingDefinition } from "@/lib/settings/registry";
import type { CenterRule } from "@/lib/settings/service";

/** null = "no limit" of a nullable integer. */
export type Draft = string | boolean | string[] | number[] | null;

export function minuteToTime(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** "HH:mm" split for the hour and minute selects (a draft that is not a time gives the default's). */
export function splitTime(
  text: string,
  fallbackMinute: number,
): { hour: string; minute: string } {
  const m =
    /^(\d{2}):(\d{2})$/.exec(text) ??
    /^(\d{2}):(\d{2})$/.exec(minuteToTime(fallbackMinute))!;
  return { hour: m[1], minute: m[2] };
}

/** Minutes offered by the minute select: every 5 minutes, or all 60 when the stored value is off that grid. */
export function minuteChoices(storedMinuteOfDay: number): string[] {
  const step = storedMinuteOfDay % 5 === 0 ? 5 : 1;
  return Array.from({ length: Math.floor(60 / step) }, (_, i) =>
    String(i * step).padStart(2, "0"),
  );
}

/** "HH:mm" to minutes after midnight; anything else is returned as typed, so the server refuses it. */
function timeToMinute(text: string): number | string {
  const m = /^(\d{2}):(\d{2})$/.exec(text);
  return m ? Number(m[1]) * 60 + Number(m[2]) : text;
}

export function draftOf(rule: CenterRule): Draft {
  const def = rule.definition;
  const v = rule.value;
  switch (def.kind) {
    case "integer":
      if (v === null) return def.blankIsUnset ? "" : null;
      return String(v);
    case "minute_of_day":
      return minuteToTime(v as number);
    case "vnd":
      return String(v);
    case "boolean":
      return v as boolean;
    case "enum":
    case "text":
      return v as string;
    case "role_list":
      return [...(v as string[])];
    case "integer_list":
      return [...(v as number[])];
  }
}

/** The value to send (and to compare with the stored one) for a draft. */
export function wireOf(rule: CenterRule, draft: Draft): unknown {
  const def = rule.definition;
  switch (def.kind) {
    case "integer": {
      if (draft === null) return null;
      const text = String(draft).trim();
      if (text === "" && def.blankIsUnset) return null;
      const n = Number(text);
      return text !== "" && Number.isFinite(n) ? n : text;
    }
    case "minute_of_day":
      return timeToMinute(String(draft));
    case "vnd":
      return Number(draft);
    case "role_list":
      return def.options.filter((r) => (draft as string[]).includes(r));
    case "integer_list":
      return [...(draft as number[])].sort((a, b) => b - a);
    default:
      return draft;
  }
}

type Labels = {
  t: (key: string, values?: Record<string, string | number>) => string;
  roleLabel: (role: string) => string;
  optionLabel: (value: string) => string;
};

const GROUPED = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });

/** A whole number of an integer setting, with thousand separators for amounts (`200.000`); plain for the rest. */
export function formatIntegerValue(def: { unit: string }, value: number): string {
  return def.unit === "vnd" ? GROUPED.format(value) : String(value);
}

/** A value as text, for "Mặc định: …". */
export function formatValue(
  def: SettingDefinition,
  value: unknown,
  { t, roleLabel, optionLabel }: Labels,
): string {
  switch (def.kind) {
    case "integer": {
      if (value === null) return t(def.blankIsUnset ? "notSet" : "noLimit");
      const unit = def.unit === "count" ? "" : t(`units.${def.unit}`);
      const text = formatIntegerValue(def, value as number);
      return unit ? `${text} ${unit}` : text;
    }
    case "minute_of_day":
      return minuteToTime(value as number);
    case "vnd":
      return formatVnd(value as number);
    case "boolean":
      return value ? t("on") : t("off");
    case "enum":
      return optionLabel(value as string);
    case "role_list":
      return (value as string[]).map(roleLabel).join(", ");
    case "integer_list":
      return (value as number[]).length === 0
        ? t("days.none")
        : `${(value as number[]).join(", ")} ${t("units.days")}`;
    case "text":
      return String(value);
  }
}
