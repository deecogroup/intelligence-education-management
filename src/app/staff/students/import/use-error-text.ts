"use client";

import { useTranslations } from "next-intl";
import { isImportFieldKey } from "@/features/import/fields";
import type { StepErrorText } from "@/features/import/step-errors";
import type { AppError, ErrorCode } from "@/lib/errors";

/**
 * Vietnamese text of an import error (0007): `errors.<code>` with its meta (field keys in
 * `meta.fields` become field names), "forbidden" → import.errors.forbidden, "fallback" (and
 * null) → the caller's generic text.
 */
export function useImportErrorText() {
  const t = useTranslations("import");
  const tError = useTranslations("errors");
  return (error: StepErrorText | AppError | null, fallback: string): string => {
    if (error === null || error === "fallback") return fallback;
    if (error === "forbidden") return t("errors.forbidden");
    const meta = error.meta ?? {};
    const values =
      typeof meta.fields === "string"
        ? {
            ...meta,
            fields: meta.fields
              .split(",")
              .map((k) => (isImportFieldKey(k) ? t(`fields.${k}`) : k))
              .join(", "),
          }
        : meta;
    return tError(error.code as ErrorCode, values);
  };
}
