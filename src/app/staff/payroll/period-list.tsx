"use client";

import { Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { PeriodStatusBadge } from "@/components/payroll/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { PayrollPeriodItem } from "@/features/payroll/service";
import type { AppError } from "@/lib/errors";
import { formatDateRange } from "@/lib/format/date";
import { deletePeriodAction } from "./actions";

const ROW_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";

// Payroll → periods (issue #142). A table from the md breakpoint, one card per period below it.
export function PeriodList({ periods }: { periods: PayrollPeriodItem[] }) {
  const t = useTranslations("payroll.periods");
  const te = useTranslations("errors");
  const router = useRouter();
  const [deleting, setDeleting] = useState<PayrollPeriodItem | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();

  function confirmDelete() {
    if (!deleting) return;
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await deletePeriodAction({ periodId: deleting.id, version: deleting.version });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(t("deleted"));
      setDeleting(null);
      router.refresh();
    });
  }

  return (
    <>
      <Table className={STACKED_ON_PHONE}>
        <TableCaption className="sr-only">{t("caption")}</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>{t("columns.period")}</TableHead>
            <TableHead>{t("columns.status")}</TableHead>
            <TableHead className="text-right">{t("columns.drafts")}</TableHead>
            <TableHead className="text-right">{t("columns.approved")}</TableHead>
            <TableHead>{t("columns.unpriced")}</TableHead>
            <TableHead className="text-right">{t("columns.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {periods.map((p) => {
            const range = formatDateRange(p.startsOn, p.endsOn);
            return (
              <TableRow key={p.id} data-testid="period-row" data-period-id={p.id} data-status={p.status}>
                <TableCell className="whitespace-nowrap font-medium max-md:w-full">
                  <Link href={`/staff/payroll/${p.id}`} className="underline-offset-4 hover:underline" aria-label={t("viewLabel", { period: range })}>
                    {range}
                  </Link>
                </TableCell>
                <TableCell>
                  <PeriodStatusBadge status={p.status} />
                </TableCell>
                <TableCell className="text-right tabular-nums" data-testid="period-drafts">
                  {p.draftCount}
                </TableCell>
                <TableCell className="text-right tabular-nums" data-testid="period-approved">
                  {p.approvedCount}
                </TableCell>
                <TableCell>
                  {p.unpricedLineCount > 0 ? (
                    <Badge variant="warning" data-testid="period-unpriced">
                      {p.unpricedLineCount}
                    </Badge>
                  ) : (
                    <span className="text-muted-foreground">0</span>
                  )}
                </TableCell>
                <TableCell className="whitespace-nowrap text-right">
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button asChild variant="outline" size="sm" className={ROW_BUTTON}>
                      <Link href={`/staff/payroll/${p.id}`} aria-label={t("viewLabel", { period: range })}>
                        {t("view")}
                      </Link>
                    </Button>
                    {p.canDelete && (
                      <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} aria-label={t("deleteLabel", { period: range })} onClick={() => setDeleting(p)} data-testid="period-delete">
                        <Trash2Icon aria-hidden />
                        <span className="md:hidden">{t("deleteShort")}</span>
                        <span className="hidden md:inline">{t("delete")}</span>
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <Dialog open={deleting !== null} onOpenChange={(o) => !o && setDeleting(null)}>
        <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="period-delete-dialog">
          <DialogHeader>
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>{deleting ? t("deleteIntro", { period: formatDateRange(deleting.startsOn, deleting.endsOn) }) : ""}</DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="period-delete-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setDeleting(null)}>
              {t("cancel")}
            </Button>
            <Button type="button" variant="destructive" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} onClick={confirmDelete} data-testid="period-delete-confirm">
              {t("deleteConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
