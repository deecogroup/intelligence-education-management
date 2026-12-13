"use client";

import { useTranslations } from "next-intl";
import { formatDisplayDate, maskDateTyping, parseDisplayDate } from "@/lib/format/date-time-input";
import { TypedValueInput, type TypedValueInputProps } from "./typed-value-input";

/**
 * Date field that always shows `dd/MM/yyyy`, whatever the browser locale is (a native
 * `type="date"` follows the OS and can show MM/dd/yyyy). Value contract: ISO `yyyy-MM-dd`.
 * Controlled (`value` + `onValueChange`) or uncontrolled (`defaultValue`); with `name` a hidden
 * field carries the ISO value for plain form posts. Typed text that is not a real date shows a
 * field error and is passed on unchanged (never turned into an empty value). `min` and `max` are ISO.
 */
export function DateInput(props: TypedValueInputProps) {
  const t = useTranslations("ui.dateInput");
  return (
    <TypedValueInput
      {...props}
      config={{
        parse: parseDisplayDate,
        format: formatDisplayDate,
        normalize: (v) => v,
        mask: maskDateTyping,
        maxLength: 10,
        placeholder: t("placeholder"),
        messages: { invalid: t("invalid"), before: (min) => t("before", { min }), after: (max) => t("after", { max }) },
      }}
    />
  );
}
