"use client";

import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { PayrollPeriodStatus } from "@/db/schema";

const VARIANT = { open: "secondary", in_review: "warning", approved: "success" } as const;

/** A period's status in words (glossary: Đang mở, Đang xem xét, Đã duyệt). */
export function PeriodStatusBadge({ status }: { status: PayrollPeriodStatus }) {
  const t = useTranslations("payroll.status");
  return (
    <Badge variant={VARIANT[status]} data-testid="period-status" data-status={status}>
      {t(status)}
    </Badge>
  );
}
