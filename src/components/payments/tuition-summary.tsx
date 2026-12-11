import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { balanceState } from "@/features/payments/form";
import { formatVnd } from "@/lib/format/money";

// Tuition figures of an enrolment (issue #84 AC3): agreed price, paid, balance (a negative balance
// is a credit, shown as "Đóng dư" with the positive amount) and the tuition status. Callers render
// it only for users who may see tuition.

export type TuitionStatusValue = "paid" | "partly_paid" | "unpaid" | "no_price";

const STATUS_BADGE = { paid: "success", partly_paid: "warning", unpaid: "outline", no_price: "secondary" } as const;

export function TuitionStatusBadge({ status }: { status: TuitionStatusValue }) {
  const t = useTranslations("payments");
  return (
    <Badge variant={STATUS_BADGE[status]} data-testid="tuition-status">
      {t(`tuitionStatus.${status}`)}
    </Badge>
  );
}

export function TuitionSummary({
  agreedPriceVnd,
  paidVnd,
  balanceVnd,
  status,
  showAgreed = true,
}: {
  agreedPriceVnd: number | null;
  paidVnd: number;
  balanceVnd: number | null;
  status: TuitionStatusValue;
  showAgreed?: boolean;
}) {
  const t = useTranslations("payments.summary");
  const credit = balanceState(balanceVnd) === "credit";
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr_auto_1fr]" data-testid="tuition-summary">
      {showAgreed ? (
        <>
          <dt className="text-muted-foreground">{t("agreedPrice")}</dt>
          <dd className="text-right tabular-nums sm:text-left">{formatVnd(agreedPriceVnd)}</dd>
        </>
      ) : null}
      <dt className="text-muted-foreground">{t("paid")}</dt>
      <dd className="text-right tabular-nums sm:text-left" data-testid="tuition-paid">
        {formatVnd(paidVnd)}
      </dd>
      <dt className="text-muted-foreground">{credit ? t("credit") : t("balance")}</dt>
      <dd className="text-right font-medium tabular-nums sm:text-left" data-testid="tuition-balance">
        {formatVnd(balanceVnd === null ? null : Math.abs(balanceVnd))}
      </dd>
      <dt className="text-muted-foreground">{t("status")}</dt>
      <dd className="text-right sm:text-left">
        <TuitionStatusBadge status={status} />
      </dd>
    </dl>
  );
}
