import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { DiscountRequestStatus } from "@/features/manual-discounts/types";

const VARIANT = { pending: "warning", approved: "success", declined: "destructive", withdrawn: "outline", closed: "outline" } as const;

/** The status of a manual discount request (issue #147), by meaning: waiting, approved, declined, withdrawn, closed (#489: the enrolment ended). */
export function DiscountStatusBadge({ status, testId = "discount-status" }: { status: DiscountRequestStatus; testId?: string }) {
  const t = useTranslations("manualDiscounts.status");
  return (
    <Badge variant={VARIANT[status]} data-testid={testId} data-status={status}>
      {t(status)}
    </Badge>
  );
}

/** A timestamp (ISO UTC) as a calendar day in the center's time zone, `dd/MM/yyyy`. */
export function dayInZone(iso: string, timeZone: string): string {
  const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)).split("-");
  return `${d}/${m}/${y}`;
}
