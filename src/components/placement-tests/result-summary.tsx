"use client";

import { useTranslations } from "next-intl";
import { formatDecimal } from "@/features/assessments/score";
import type { PlacementResultView } from "@/features/placement-tests/types";
import { formatDate } from "@/lib/format/date";

/** The stored result: day, score (with its maximum), scale, level and comment. */
export function ResultSummary({ result }: { result: PlacementResultView }) {
  const t = useTranslations("placementTests.section");
  const score = result.score === null ? null : result.maxScore ? t("scoreOf", { score: formatDecimal(result.score), max: formatDecimal(result.maxScore) }) : t("score", { score: formatDecimal(result.score) });
  return (
    <dl className="flex flex-col gap-0.5 rounded-md bg-muted/50 p-3 text-sm" data-testid="placement-result">
      <dt className="sr-only">{t("resultTitle")}</dt>
      <dd className="text-muted-foreground tabular-nums">{t("assessedOn", { date: formatDate(result.assessedOn) })}</dd>
      {score && <dd className="tabular-nums">{score}</dd>}
      {result.scale && <dd>{t("scale", { scale: result.scale })}</dd>}
      {result.level && (
        <dd className="font-medium" data-testid="placement-result-level">
          {t("level", { level: result.level })}
        </dd>
      )}
      {result.comment && <dd className="break-words">{t("comment", { comment: result.comment })}</dd>}
    </dl>
  );
}
