import { SparklesIcon } from "lucide-react";
import { useTranslations } from "next-intl";

/**
 * Under a teacher's note written with AI help (#699, ADR 0031 §9): small, quiet, no button. Shown only with a note and
 * the mark; the callers decide that.
 */
export function AiNoteLabel({ testId }: { testId: string }) {
  const t = useTranslations("portal");
  return (
    <p className="flex items-start gap-1.5 text-[0.8125rem] leading-snug text-muted-foreground" data-testid={testId}>
      <SparklesIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
      <span>{t("aiNoteLabel")}</span>
    </p>
  );
}
