"use client";

import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { PayRateItem } from "@/features/pay-rates/service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

/** Classes that turn a table into stacked cards on phones, so no column is hidden behind sideways scroll. */
export const STACKED_ON_PHONE =
  "max-md:block max-md:[&_thead]:sr-only max-md:[&_tbody]:block max-md:[&_tr]:flex max-md:[&_tr]:flex-wrap max-md:[&_tr]:items-center max-md:[&_tr]:gap-x-4 max-md:[&_tr]:gap-y-2 max-md:[&_tr]:p-3 max-md:[&_td]:p-0";

type RateLike = Pick<PayRateItem, "unit" | "amountVnd" | "scope" | "courseName" | "level">;

/** The words for what a rate pays and for what, from the glossary terms in messages/vi.json. */
export function useRateText() {
  const t = useTranslations("payRates");
  return {
    /** `250.000 ₫ / buổi` or `300.000 ₫ / giờ`. */
    amount: (r: Pick<RateLike, "unit" | "amountVnd">) => t(r.unit === "per_hour" ? "perHour" : "perSession", { amount: formatVnd(r.amountVnd) }),
    scope: (r: Pick<RateLike, "scope" | "courseName" | "level">) =>
      r.scope === "course" ? t("scope.course", { course: r.courseName ?? "" }) : r.scope === "level" ? t("scope.level", { level: r.level ?? "" }) : t("scope.general"),
  };
}

const PHASE_VARIANT = { current: "success", upcoming: "secondary", superseded: "outline" } as const;

/**
 * One branch's rates, newest start first (issue #141). A table from the md breakpoint; below it every rate is a
 * card. `renderActions` adds the edit and delete buttons for roles that write; the teacher's own view and branch
 * managers pass none.
 */
export function RateTable({ rates, branchName, renderActions }: { rates: PayRateItem[]; branchName: string; renderActions?: (rate: PayRateItem) => ReactNode }) {
  const t = useTranslations("payRates");
  const text = useRateText();
  return (
    <Table className={STACKED_ON_PHONE}>
      <TableCaption className="sr-only">{t("caption", { branch: branchName })}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>{t("columns.scope")}</TableHead>
          <TableHead>{t("columns.rate")}</TableHead>
          <TableHead>{t("columns.from")}</TableHead>
          <TableHead>{t("columns.status")}</TableHead>
          {renderActions && <TableHead className="text-right">{t("columns.actions")}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rates.map((r) => (
          <TableRow key={r.id} data-testid="pay-rate-row" data-rate-id={r.id} data-phase={r.phase} data-scope={r.scope}>
            <TableCell className="min-w-36 whitespace-normal max-md:w-full max-md:font-medium">{text.scope(r)}</TableCell>
            <TableCell className="whitespace-nowrap font-medium tabular-nums" data-testid="pay-rate-amount">
              {text.amount(r)}
            </TableCell>
            <TableCell className="whitespace-nowrap">{formatDate(r.effectiveFrom)}</TableCell>
            <TableCell className="whitespace-normal">
              <Badge variant={PHASE_VARIANT[r.phase]}>{t(`phase.${r.phase}` as never)}</Badge>
              {renderActions && r.locked && <p className="mt-1 text-xs text-muted-foreground">{t("lockedNote")}</p>}
              {renderActions && !r.locked && r.inUse && <p className="mt-1 text-xs text-muted-foreground">{t("inUseNote")}</p>}
            </TableCell>
            {renderActions && <TableCell className="max-md:ml-auto">{renderActions(r)}</TableCell>}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
