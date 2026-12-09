"use client";

import { useTranslations } from "next-intl";
import { formatPercentBp, monthParts } from "@/features/commission-rules/form";
import type { PreviewLine, RuleItem } from "@/features/commission-rules/service";
import { formatVnd } from "@/lib/format/money";

/** `Tháng 12/2026`, from a first-of-month ISO date. */
export function useMonthLabel() {
  const t = useTranslations("commissionRules");
  return (monthIso: string) => t("month", monthParts(monthIso));
}

/** `tháng 12/2026` (lower case), for use inside a sentence such as "Từ tháng 12/2026". */
export function useMonthInline() {
  const t = useTranslations("commissionRules");
  return (monthIso: string) => t("monthInline", monthParts(monthIso));
}

/** Classes that turn a table into stacked cards on phones, so no column is hidden behind sideways scroll. */
export const STACKED_ON_PHONE =
  "max-md:block max-md:[&_thead]:sr-only max-md:[&_tbody]:block max-md:[&_tr]:flex max-md:[&_tr]:flex-wrap max-md:[&_tr]:items-center max-md:[&_tr]:gap-x-4 max-md:[&_tr]:gap-y-2 max-md:[&_tr]:p-3 max-md:[&_td]:p-0";

type RuleLike = Pick<RuleItem | PreviewLine, "kind" | "percentBp" | "amountVnd" | "thresholdVnd" | "enrolmentKind" | "courseId">;

/** The words for what a rule pays and for whom, from the glossary terms in messages/vi.json. */
export function useRuleText() {
  const t = useTranslations("commissionRules");
  return {
    enrolmentKind: (kind: RuleLike["enrolmentKind"]) => t(`enrolmentKinds.${kind}` as never),
    course: (courseName: string | null) => courseName ?? t("allCourses"),
    /** A tier's bonus: `5% doanh thu tháng` or a fixed amount. */
    tierPays: (r: RuleLike) =>
      r.percentBp !== null ? t("bonusPercent", { percent: formatPercentBp(r.percentBp) }) : t("paysAmount", { amount: formatVnd(r.amountVnd) }),
    /** What the rule pays: `5%` of each payment, `500.000 ₫` per enrolment, or a tier's bonus. */
    pays: (r: RuleLike) =>
      r.percentBp !== null ? t("paysPercent", { percent: formatPercentBp(r.percentBp) }) : t("paysAmount", { amount: formatVnd(r.amountVnd) }),
  };
}
