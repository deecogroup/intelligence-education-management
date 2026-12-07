import { createTranslator } from "next-intl";
import vi from "../../../../messages/vi.json";
import type { Locale } from "@/i18n/config";

/** Exactly six digits (0004 §8). */
export const ONE_TIME_CODE_PATTERN = /^[0-9]{6}$/;

/**
 * The SMS text for a one-time code, from `messageTemplates.oneTimeCode.sms` in the Vietnamese
 * messages (docs/content/messages/one-time-code.md). Only the center's name and the code go
 * in: never the person's name, their children or anything else about them.
 */
export function renderOneTimeCodeText(input: { locale: Locale; centerName: string; code: string }): string {
  const t = createTranslator({ locale: input.locale, messages: vi, namespace: "messageTemplates.oneTimeCode" });
  return t("sms", { centerName: input.centerName.trim(), code: input.code });
}
