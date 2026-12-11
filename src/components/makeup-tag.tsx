import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";

/** The "Học bù" tag on a roster or attendance row (issue #126): a one-day make-up place. */
export function MakeupTag({ className }: { className?: string }) {
  const t = useTranslations("makeupScheduling");
  return (
    <Badge variant="secondary" className={className} data-testid="makeup-tag">
      {t("tag")}
    </Badge>
  );
}
