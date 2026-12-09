import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

/** The "Học thử" tag on a roster or attendance row (issue #154): a lead's one-day trial place. */
export function TrialTag({ className }: { className?: string }) {
  const t = useTranslations("trials");
  return (
    <Badge variant="warning" className={className} data-testid="trial-tag">
      {t("tag")}
    </Badge>
  );
}
