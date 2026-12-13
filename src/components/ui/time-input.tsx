"use client";

import { useTranslations } from "next-intl";
import { maskTimeTyping, normalizeTimeValue, parseDisplayTime } from "@/lib/format/date-time-input";
import { TypedValueInput, type TypedValueInputProps } from "./typed-value-input";

/**
 * Time field that always shows 24-hour `HH:mm`, whatever the browser locale is (a native
 * `type="time"` shows AM/PM on 12-hour systems). Value contract: `HH:mm`. Same API and behaviour
 * as DateInput; typing digits only (`1830`) inserts the colon.
 */
export function TimeInput(props: TypedValueInputProps) {
  const t = useTranslations("ui.timeInput");
  return (
    <TypedValueInput
      {...props}
      config={{
        parse: parseDisplayTime,
        format: (v) => v,
        normalize: normalizeTimeValue,
        mask: maskTimeTyping,
        maxLength: 5,
        placeholder: t("placeholder"),
        messages: { invalid: t("invalid"), before: (min) => t("before", { min }), after: (max) => t("after", { max }) },
      }}
    />
  );
}
