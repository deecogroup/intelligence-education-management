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

type RuleLike = Pick<RuleItem | PreviewLine, "kind" | "percentBp" | "amountVnd" | "thresholdVnd" | "enrolmentKind" | "courseId">;

/** The words for what a rule pays and for whom, from the glossary terms in messages/vi.json. */
export function useRuleText() {
  const t = useTranslations("commissionRules");
  return {
    enrolmentKind: (kind: RuleLike["enrolmentKind"]) => t(`enrolmentKinds.${kind}` as never),
    course: (courseName: string | null) => courseName ?? t("allCourses"),
    /** What the rule pays: `5%` of each payment, `500.000 ₫` per enrolment, or a tier's bonus. */
    pays: (r: RuleLike) =>
      r.percentBp !== null ? t("paysPercent", { percent: formatPercentBp(r.percentBp) }) : t("paysAmount", { amount: formatVnd(r.amountVnd) }),
  };
}
