"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { nativeSelect } from "@/components/ui/native-select";
import { CUSTOM_FIELD_LIMITS } from "@/db/schema";
import type { StudentFormField } from "@/features/student-fields/types";

/** The form's name for a field's input; the submit handler reads the values back by it. */
export const customFieldInputName = (id: string) => `cf-${id}`;

/**
 * The center's own fields (issue #172) as inputs, in the center's order: text, number (typed, no thousands
 * separator), date (dd/mm/yyyy), list (a native select of the options in use; an option archived since stays
 * shown for the student who already has it). `field` is the student form's labelled-row helper.
 */
export function CustomFieldInputs({
  fields,
  values,
  inputId,
  invalid,
  field,
}: {
  fields: StudentFormField[];
  /** The student's raw values by field id (a list: the option id). */
  values: Record<string, string>;
  inputId: (name: string) => string;
  invalid: (name: string) => Record<string, unknown>;
  field: (name: string, label: ReactNode, input: ReactNode, hint?: string) => ReactNode;
}) {
  const t = useTranslations("students.form");
  return (
    <>
      {fields.map((f) => {
        const name = `customFields.${f.id}`;
        const common = { id: inputId(name), name: customFieldInputName(f.id), defaultValue: values[f.id] ?? "", "aria-required": f.required ? true : undefined, ...invalid(name) };
        const label = (
          <>
            {f.label}
            {f.required && (
              <span aria-hidden className="ml-0.5 text-destructive">
                *
              </span>
            )}
            {f.required && <span className="sr-only"> ({t("requiredMark")})</span>}
          </>
        );
        let control: ReactNode;
        if (f.type === "list") {
          const current = values[f.id] ?? "";
          const shown = f.options.filter((o) => !o.archived || o.id === current);
          control = (
            <select {...common} className={nativeSelect}>
              <option value="">{t("extraChoose")}</option>
              {shown.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
          );
        } else if (f.type === "date") {
          const { defaultValue, ...rest } = common;
          control = <DateInput {...rest} defaultValue={defaultValue} />;
        } else if (f.type === "number") {
          control = <Input {...common} inputMode="decimal" autoComplete="off" />;
        } else {
          control = <Input {...common} maxLength={CUSTOM_FIELD_LIMITS.textLength} autoComplete="off" />;
        }
        return <div key={f.id}>{field(name, label, control)}</div>;
      })}
    </>
  );
}
